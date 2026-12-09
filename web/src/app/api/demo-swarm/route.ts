import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import {
  createPublicClient, createWalletClient, formatEther, formatUnits,
  http, isAddress, isHex, parseSignature, type Address, type Hex,
} from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import {
  aevumTestnet, authorizationWindow, checkoutTypedData, erc20Abi,
  TUSD8_ADDRESS, TUSD8_DECIMALS, ZEROLOCK_AEVUM_ADDRESS, zeroLockSplitAbi,
} from "@aevum-kit/aevum";
import { explain } from "@/lib/errors";

export const runtime = "nodejs";
const SHARE = 10_000n; // 0.01 tUSD8 per agent -> 0.03 tUSD8 total
const AGENT_NAMES = ["Agent Alpha (Data)", "Agent Beta (Compute)", "Agent Gamma (Verify)"] as const;
const STAGED_TTL_MS = 9 * 60_000;

const rawDemoLimit = process.env.DEMO_DAILY_TX_LIMIT?.trim() ?? "";
const DEMO_DAILY_TX_LIMIT = /^[1-9]\d*$/.test(rawDemoLimit) ? Number(rawDemoLimit) : 40;
let demoInFlight = false;
let demoDay = "";
let demoSentToday = 0;

function claimDemoSlot(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== demoDay) { demoDay = today; demoSentToday = 0; }
  if (demoSentToday >= DEMO_DAILY_TX_LIMIT) return false;
  demoSentToday++;
  return true;
}

const hits = new Map<string, number[]>();
function limited(bucket: string, max: number): boolean {
  const now = Date.now();
  if (hits.size > 2_000) {
    for (const [k, ts] of hits) if (ts.every((t) => now - t >= 60_000)) hits.delete(k);
  }
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  return recent.length > max;
}

function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  return req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || req.headers.get("x-real-ip")?.trim() || "unknown";
}

interface StagedPledge {
  payer: Address;
  amount: bigint;
  validAfter: bigint;
  validBefore: bigint;
  v: number;
  r: Hex;
  s: Hex;
  sigPreview: string;
  noncePreview: string;
}

interface StagedPool {
  id: Hex;
  createdAt: number;
  pool: {
    merchant: Address;
    targetAmount: bigint;
    deadline: bigint;
    salt: Hex;
    agentsOnly: boolean;
    feeBps: number;
  };
  validAfter: bigint;
  validBefore: bigint;
  pledges: (StagedPledge | null)[];
  revokedByBeta: boolean;
  revokeTxHash?: Hex;
  revokeBlock?: string;
  settled: boolean;
}

const stagedPools = new Map<string, StagedPool>();
function pruneStaged() {
  const now = Date.now();
  for (const [k, v] of stagedPools) {
    if (now - v.createdAt >= STAGED_TTL_MS) stagedPools.delete(k);
  }
  while (stagedPools.size > 100) {
    const oldest = stagedPools.keys().next().value;
    if (oldest) stagedPools.delete(oldest);
    else break;
  }
}

function serializeStaged(s: StagedPool) {
  return {
    poolId: s.id,
    targetTotal: formatUnits(s.pool.targetAmount, TUSD8_DECIMALS),
    agentsOnly: s.pool.agentsOnly,
    deadline: s.pool.deadline.toString(),
    revokedByBeta: s.revokedByBeta,
    revokeTxHash: s.revokeTxHash ?? null,
    revokeBlock: s.revokeBlock ?? null,
    settled: s.settled,
    pledges: s.pledges.map((p) =>
      p
        ? { signed: true, sigPreview: p.sigPreview, noncePreview: p.noncePreview }
        : { signed: false, sigPreview: null, noncePreview: null }
    ),
  };
}

const cache = new Map<string, PrivateKeyAccount | null>();
function loadAccount(name: string): PrivateKeyAccount | undefined {
  if (cache.has(name)) return cache.get(name) ?? undefined;
  const raw = process.env[name]?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  const acc = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  cache.set(name, acc);
  return acc ?? undefined;
}

function loadCfg() {
  const relayer = loadAccount("RELAYER_PRIVATE_KEY");
  const a1 = loadAccount("DEMO_AGENT_1_KEY");
  const a2 = loadAccount("DEMO_AGENT_2_KEY");
  const a3 = loadAccount("DEMO_AGENT_3_KEY");
  const rawC = process.env.NEXT_PUBLIC_ZEROLOCK_AEVUM?.trim();
  const contract: Address = rawC && isAddress(rawC) ? rawC : ZEROLOCK_AEVUM_ADDRESS;
  const rawM = process.env.DEMO_MERCHANT_ADDRESS?.trim();
  const merchant: Address | undefined = rawM && isAddress(rawM) ? rawM : relayer?.address;
  return { relayer, agents: a1 && a2 && a3 ? ([a1, a2, a3] as const) : undefined, contract, merchant };
}

function getClient() {
  const transport = http(undefined, { retryCount: 4, retryDelay: 500 });
  return { transport, client: createPublicClient({ chain: aevumTestnet, transport }) };
}

async function balances(client: ReturnType<typeof getClient>["client"], addrs: readonly Address[], merchant: Address) {
  const [aBals, mBal] = await Promise.all([
    Promise.all(addrs.map((a) => client.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [a] }))),
    client.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [merchant] }),
  ]);
  return { agents: aBals.map((b) => formatUnits(b, TUSD8_DECIMALS)), merchant: formatUnits(mBal, TUSD8_DECIMALS) };
}

export async function GET() {
  const cfg = loadCfg();
  if (!cfg.relayer || !cfg.agents || !cfg.merchant) return NextResponse.json({ enabled: false, contract: cfg.contract });
  const { client } = getClient();
  const [ids, bals, gas] = await Promise.all([
    Promise.all(cfg.agents.map((a) => client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "agentIdOf", args: [a.address] }))),
    balances(client, cfg.agents.map((a) => a.address), cfg.merchant),
    client.getBalance({ address: cfg.relayer.address }),
  ]);
  return NextResponse.json({
    enabled: true, contract: cfg.contract, relayer: cfg.relayer.address,
    relayerGas: Number(formatEther(gas)).toFixed(4), merchant: cfg.merchant, merchantBalance: bals.merchant,
    sharePerAgent: formatUnits(SHARE, TUSD8_DECIMALS), targetTotal: formatUnits(SHARE * 3n, TUSD8_DECIMALS),
    agentsOnly: ids.every((id) => id > 0n),
    agents: cfg.agents.map((a, i) => ({ name: AGENT_NAMES[i], address: a.address, agentId: ids[i].toString(), balance: bals.agents[i] })),
  });
}

export async function POST(req: Request) {
  const ip = clientIp(req);
  if (limited(`demo-ui:${ip}`, 45)) return NextResponse.json({ error: "Too many requests. Wait a minute." }, { status: 429 });

  const cfg = loadCfg();
  if (!cfg.relayer || !cfg.agents || !cfg.merchant) return NextResponse.json({ error: "Demo wallets not configured." }, { status: 503 });

  let body: { action?: string; poolId?: string; agentIndex?: number | "all"; tamperMerchant?: boolean } = {};
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON." }, { status: 400 }); }

  const { transport, client } = getClient();
  const addrs = cfg.agents.map((a) => a.address);
  pruneStaged();

  // 1. CREATE A NEW STAGED POOL (0 gas, 0 tx)
  if (body.action === "create") {
    try {
      const ids = await Promise.all(
        cfg.agents.map((a) => client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "agentIdOf", args: [a.address] }))
      );
      const agentsOnly = ids.every((id) => id > 0n);
      const { validAfter, validBefore } = authorizationWindow(600);
      const pool = {
        merchant: cfg.merchant,
        targetAmount: SHARE * 3n,
        deadline: validBefore - 60n,
        salt: `0x${randomBytes(32).toString("hex")}` as Hex,
        agentsOnly,
        feeBps: 0,
      };
      const id = await client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "poolId", args: [pool] });
      const staged: StagedPool = {
        id,
        createdAt: Date.now(),
        pool,
        validAfter,
        validBefore,
        pledges: [null, null, null],
        revokedByBeta: false,
        settled: false,
      };
      stagedPools.set(id, staged);
      return NextResponse.json({ staged: serializeStaged(staged) });
    } catch (e) {
      return NextResponse.json({ error: explain(e) }, { status: 400 });
    }
  }

  const poolId = typeof body.poolId === "string" ? body.poolId : "";
  const staged = stagedPools.get(poolId);
  if (!staged) {
    return NextResponse.json({ error: "Staged pool expired or reset. Click 'New Pool' to start a fresh round." }, { status: 404 });
  }
  if (staged.settled) {
    return NextResponse.json({ error: "This staged pool is already settled. Click 'New Pool' for a fresh round." }, { status: 409 });
  }

  // 2. SIGN ONE OR ALL AGENTS OFF-CHAIN (0 gas, 0 tx)
  if (body.action === "sign") {
    const indices =
      body.agentIndex === "all"
        ? [0, 1, 2]
        : typeof body.agentIndex === "number" && [0, 1, 2].includes(body.agentIndex)
          ? [body.agentIndex]
          : null;
    if (!indices) return NextResponse.json({ error: "Invalid agentIndex (0, 1, 2, or 'all')." }, { status: 400 });

    try {
      await Promise.all(
        indices.map(async (i) => {
          if (staged.pledges[i]) return;
          const agent = cfg.agents![i];
          const nonce = await client.readContract({
            address: cfg.contract,
            abi: zeroLockSplitAbi,
            functionName: "authorizationNonce",
            args: [staged.id, agent.address],
          });
          const sig = await agent.signTypedData(
            checkoutTypedData(aevumTestnet.id, TUSD8_ADDRESS, {
              from: agent.address,
              to: cfg.contract,
              value: SHARE,
              validAfter: staged.validAfter,
              validBefore: staged.validBefore,
              nonce,
            })
          );
          const { v, r, s, yParity } = parseSignature(sig);
          staged.pledges[i] = {
            payer: agent.address,
            amount: SHARE,
            validAfter: staged.validAfter,
            validBefore: staged.validBefore,
            v: v !== undefined ? Number(v) : 27 + (yParity ?? 0),
            r,
            s,
            sigPreview: `${sig.slice(0, 10)}…${sig.slice(-6)}`,
            noncePreview: `${nonce.slice(0, 10)}…${nonce.slice(-6)}`,
          };
        })
      );
      return NextResponse.json({ staged: serializeStaged(staged) });
    } catch (e) {
      return NextResponse.json({ error: explain(e) }, { status: 400 });
    }
  }

  // 3. AGENT BETA REVOKES ON-CHAIN (1 real tx from Agent Beta)
  if (body.action === "revoke") {
    if (staged.revokedByBeta) {
      return NextResponse.json({ staged: serializeStaged(staged), revokeTxHash: staged.revokeTxHash, blockNumber: staged.revokeBlock });
    }
    if (limited(`demo-tx:${ip}`, 8)) return NextResponse.json({ error: "On-chain demo rate limit hit. Wait a minute." }, { status: 429 });
    if (demoInFlight) return NextResponse.json({ error: "Another demo transaction is settling. Retry in a few seconds." }, { status: 409 });

    demoInFlight = true;
    let demoSlotClaimed = false;
    try {
      if (!claimDemoSlot()) return NextResponse.json({ error: "Demo daily transaction limit reached." }, { status: 429 });
      demoSlotClaimed = true;
      const a2 = cfg.agents[1];
      const w2 = createWalletClient({ account: a2, chain: aevumTestnet, transport });
      const rCall = { account: a2, address: cfg.contract, abi: zeroLockSplitAbi, functionName: "revokePledge", args: [staged.id] } as const;
      await client.simulateContract(rCall);
      const revokeTxHash = await w2.writeContract({ ...rCall, type: "legacy" });
      const rRec = await client.waitForTransactionReceipt({ hash: revokeTxHash });
      if (rRec.status !== "success") throw new Error("Revocation transaction reverted on-chain.");
      staged.revokedByBeta = true;
      staged.revokeTxHash = revokeTxHash;
      staged.revokeBlock = rRec.blockNumber.toString();
      return NextResponse.json({ staged: serializeStaged(staged), revokeTxHash, blockNumber: staged.revokeBlock });
    } catch (e) {
      if (demoSlotClaimed) demoSentToday = Math.max(0, demoSentToday - 1);
      return NextResponse.json({ error: explain(e) }, { status: 400 });
    } finally {
      demoInFlight = false;
    }
  }

  // 4. SETTLE OR VERIFY ON-CHAIN REJECTION (tamper / revoke / partial / full atomic tx)
  if (body.action === "settle") {
    const active = staged.pledges.filter((p): p is StagedPledge => p !== null);
    if (active.length === 0) {
      return NextResponse.json({ error: "Sign at least one agent off-chain before testing settlement." }, { status: 400 });
    }
    const contractPledges = active.map(({ payer, amount, validAfter, validBefore, v, r, s }) => ({
      payer, amount, validAfter, validBefore, v, r, s,
    }));

    const tamper = Boolean(body.tamperMerchant);
    const shouldSimulateReject = tamper || staged.revokedByBeta || active.length < 3;

    if (shouldSimulateReject) {
      try {
        const before = await balances(client, addrs, cfg.merchant);
        const attacker: Address = "0x000000000000000000000000000000000000dEaD";
        const targetPool = tamper ? { ...staged.pool, merchant: attacker } : staged.pool;
        let revertReason: string | null = null;
        try {
          await client.simulateContract({
            account: cfg.relayer,
            address: cfg.contract,
            abi: zeroLockSplitAbi,
            functionName: "settlePool",
            args: [targetPool, contractPledges],
          });
        } catch (e) {
          revertReason = explain(e);
        }
        if (!revertReason) {
          return NextResponse.json({ error: "Unexpectedly passed simulation without reverting." }, { status: 500 });
        }
        const scenario = tamper ? "tamper" : staged.revokedByBeta ? "revoke" : "partial";
        return NextResponse.json({
          scenario,
          blocked: true,
          poolId: staged.id,
          signedCount: active.length,
          attemptedMerchant: tamper ? attacker : undefined,
          revokeTxHash: staged.revokeTxHash,
          blockNumber: staged.revokeBlock,
          revertReason,
          balancesBefore: before,
          balancesAfter: before,
          staged: serializeStaged(staged),
        });
      } catch (e) {
        return NextResponse.json({ error: explain(e) }, { status: 400 });
      }
    }

    // Happy path: all 3 signed, not revoked, not tampered -> broadcast 1 atomic relayer tx
    if (limited(`demo-tx:${ip}`, 8)) return NextResponse.json({ error: "On-chain demo rate limit hit. Wait a minute." }, { status: 429 });
    if (demoInFlight) return NextResponse.json({ error: "Another demo transaction is settling. Retry in a few seconds." }, { status: 409 });

    demoInFlight = true;
    let demoSlotClaimed = false;
    try {
      const before = await balances(client, addrs, cfg.merchant);
      const call = { account: cfg.relayer, address: cfg.contract, abi: zeroLockSplitAbi, functionName: "settlePool", args: [staged.pool, contractPledges] } as const;
      await client.simulateContract(call);
      if (!claimDemoSlot()) return NextResponse.json({ error: "Demo daily transaction limit reached." }, { status: 429 });
      demoSlotClaimed = true;
      const relayerWallet = createWalletClient({ account: cfg.relayer, chain: aevumTestnet, transport });
      const txHash = await relayerWallet.writeContract({ ...call, type: "legacy" });
      const receipt = await client.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") throw new Error("Settlement transaction reverted on-chain.");
      staged.settled = true;
      const after = await balances(client, addrs, cfg.merchant);
      return NextResponse.json({
        scenario: "settle",
        blocked: false,
        poolId: staged.id,
        txHash,
        blockNumber: receipt.blockNumber.toString(),
        agentsOnly: staged.pool.agentsOnly,
        targetTotal: formatUnits(staged.pool.targetAmount, TUSD8_DECIMALS),
        balancesBefore: before,
        balancesAfter: after,
        staged: serializeStaged(staged),
      });
    } catch (e) {
      if (demoSlotClaimed) demoSentToday = Math.max(0, demoSentToday - 1);
      return NextResponse.json({ error: explain(e) }, { status: 400 });
    } finally {
      demoInFlight = false;
    }
  }

  return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
}
