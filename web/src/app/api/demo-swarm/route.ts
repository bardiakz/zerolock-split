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
const DEFAULT_SHARE = 10_000n; // 0.01 tUSD8
const MAX_BUILTIN_SHARE = 50_000n; // 0.05 tUSD8 cap per built-in agent per pool
const MAX_CUSTOM_SHARE = 100_000_000n; // 100 tUSD8 cap per custom agent
const MIN_TARGET_AMOUNT = 1_000n; // 0.001 tUSD8
const MIN_REVOKE_GAS = 500_000_000_000_000n; // 0.0005 tQDAY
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

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,18}$/.test(v);

interface StagedPledge {
  payer: Address;
  amount: bigint;
  validAfter: bigint;
  validBefore: bigint;
  v: number;
  r: Hex;
  s: Hex;
  sigPreview: string;
}

interface StagedParticipant {
  kind: "builtin" | "custom";
  builtInIndex?: 0 | 1 | 2;
  address: Address;
  amount: bigint;
  nonce: Hex;
  pledge: StagedPledge | null;
  revoked: boolean;
  revokeTxHash?: Hex;
  revokeBlock?: string;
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
  participants: StagedParticipant[];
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
    targetAmount: s.pool.targetAmount.toString(),
    targetTotal: formatUnits(s.pool.targetAmount, TUSD8_DECIMALS),
    agentsOnly: s.pool.agentsOnly,
    deadline: s.pool.deadline.toString(),
    validAfter: s.validAfter.toString(),
    validBefore: s.validBefore.toString(),
    settled: s.settled,
    participants: s.participants.map((p) => ({
      kind: p.kind,
      builtInIndex: p.builtInIndex ?? null,
      address: p.address,
      amount: p.amount.toString(),
      amountFormatted: formatUnits(p.amount, TUSD8_DECIMALS),
      nonce: p.nonce,
      signed: Boolean(p.pledge),
      sigPreview: p.pledge?.sigPreview ?? null,
      revoked: p.revoked,
      revokeTxHash: p.revokeTxHash ?? null,
      revokeBlock: p.revokeBlock ?? null,
    })),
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
  const [ids, bals, relayerGas, agentGases] = await Promise.all([
    Promise.all(cfg.agents.map((a) => client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "agentIdOf", args: [a.address] }))),
    balances(client, cfg.agents.map((a) => a.address), cfg.merchant),
    client.getBalance({ address: cfg.relayer.address }),
    Promise.all(cfg.agents.map((a) => client.getBalance({ address: a.address }))),
  ]);
  return NextResponse.json({
    enabled: true,
    contract: cfg.contract,
    relayer: cfg.relayer.address,
    relayerGas: Number(formatEther(relayerGas)).toFixed(4),
    merchant: cfg.merchant,
    merchantBalance: bals.merchant,
    sharePerAgent: formatUnits(DEFAULT_SHARE, TUSD8_DECIMALS),
    targetTotal: formatUnits(DEFAULT_SHARE * 3n, TUSD8_DECIMALS),
    agentsOnly: ids.every((id) => id > 0n),
    agents: cfg.agents.map((a, i) => ({
      name: AGENT_NAMES[i],
      address: a.address,
      agentId: ids[i].toString(),
      balance: bals.agents[i],
      gasBalance: Number(formatEther(agentGases[i])).toFixed(4),
      canRevoke: agentGases[i] >= MIN_REVOKE_GAS,
    })),
  });
}

export async function POST(req: Request) {
  const ip = clientIp(req);
  if (limited(`demo-ui:${ip}`, 60)) return NextResponse.json({ error: "Too many requests. Wait a minute." }, { status: 429 });

  const cfg = loadCfg();
  if (!cfg.relayer || !cfg.agents || !cfg.merchant) return NextResponse.json({ error: "Demo wallets not configured." }, { status: 503 });

  let body: {
    action?: string;
    poolId?: string;
    agentIndex?: number | "all";
    builtInShares?: unknown;
    customParticipants?: unknown;
    targetAmount?: unknown;
    payer?: string;
    signature?: string;
    txHash?: string;
    tamperMerchant?: boolean;
  } = {};
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON." }, { status: 400 }); }

  const { transport, client } = getClient();
  const builtInAddrs = cfg.agents.map((a) => a.address);
  pruneStaged();

  // 1. CREATE A NEW STAGED POOL WITH CUSTOM SHARES + OPTIONAL CUSTOM AGENTS (0 gas, 0 tx)
  if (body.action === "create") {
    try {
      const shares: bigint[] = [DEFAULT_SHARE, DEFAULT_SHARE, DEFAULT_SHARE];
      if (body.builtInShares !== undefined) {
        if (!Array.isArray(body.builtInShares) || body.builtInShares.length !== 3) {
          return NextResponse.json({ error: "builtInShares must be an array of 3 base-unit amounts." }, { status: 400 });
        }
        for (let i = 0; i < 3; i++) {
          if (!isUint(body.builtInShares[i])) return NextResponse.json({ error: "Invalid built-in share amount." }, { status: 400 });
          const amt = BigInt(body.builtInShares[i]);
          if (amt > MAX_BUILTIN_SHARE) {
            return NextResponse.json({ error: "Built-in demo agent shares are capped at 0.05 tUSD8 each." }, { status: 400 });
          }
          shares[i] = amt;
        }
      }

      const seen = new Set<string>();
      const draft: { kind: "builtin" | "custom"; builtInIndex?: 0 | 1 | 2; address: Address; amount: bigint }[] = [];
      for (let i = 0; i < 3; i++) {
        if (shares[i] > 0n) {
          seen.add(cfg.agents[i].address.toLowerCase());
          draft.push({ kind: "builtin", builtInIndex: i as 0 | 1 | 2, address: cfg.agents[i].address, amount: shares[i] });
        }
      }

      if (Array.isArray(body.customParticipants)) {
        if (body.customParticipants.length > 10) {
          return NextResponse.json({ error: "At most 10 custom agents per pool." }, { status: 400 });
        }
        for (const item of body.customParticipants) {
          const c = item as { address?: unknown; amount?: unknown };
          if (typeof c.address !== "string" || !isAddress(c.address) || !isUint(c.amount)) {
            return NextResponse.json({ error: "Malformed custom agent entry." }, { status: 400 });
          }
          const lower = c.address.toLowerCase();
          if (seen.has(lower)) return NextResponse.json({ error: "Duplicate participant address in pool." }, { status: 400 });
          const amt = BigInt(c.amount);
          if (amt <= 0n || amt > MAX_CUSTOM_SHARE) {
            return NextResponse.json({ error: "Custom agent share must be between 0.000001 and 100 tUSD8." }, { status: 400 });
          }
          seen.add(lower);
          draft.push({ kind: "custom", address: c.address as Address, amount: amt });
        }
      }

      if (draft.length === 0 || draft.length > 25) {
        return NextResponse.json({ error: "Pool must include between 1 and 25 participants with non-zero shares." }, { status: 400 });
      }
      const sumShares = draft.reduce((sum, p) => sum + p.amount, 0n);
      let targetAmount = sumShares;
      if (body.targetAmount !== undefined && body.targetAmount !== null && body.targetAmount !== "") {
        if (!isUint(body.targetAmount)) {
          return NextResponse.json({ error: "Invalid pool target amount." }, { status: 400 });
        }
        targetAmount = BigInt(body.targetAmount);
        if (targetAmount > MAX_CUSTOM_SHARE * 25n) {
          return NextResponse.json({ error: "Pool target exceeds demo maximum." }, { status: 400 });
        }
      }
      if (targetAmount < MIN_TARGET_AMOUNT) {
        return NextResponse.json({ error: "Total pool target must be at least 0.001 tUSD8." }, { status: 400 });
      }

      const ids = await Promise.all(
        draft.map((p) => client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "agentIdOf", args: [p.address] }))
      );
      const agentsOnly = ids.every((id) => id > 0n);
      const { validAfter, validBefore } = authorizationWindow(600);
      const pool = {
        merchant: cfg.merchant,
        targetAmount,
        deadline: validBefore - 60n,
        salt: `0x${randomBytes(32).toString("hex")}` as Hex,
        agentsOnly,
        feeBps: 0,
      };
      const id = await client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "poolId", args: [pool] });
      const nonces = await Promise.all(
        draft.map((p) => client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "authorizationNonce", args: [id, p.address] }))
      );

      const staged: StagedPool = {
        id,
        createdAt: Date.now(),
        pool,
        validAfter,
        validBefore,
        participants: draft.map((p, i) => ({
          ...p,
          nonce: nonces[i],
          pledge: null,
          revoked: false,
        })),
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

  // 2. SIGN BUILT-IN AGENT(S) OFF-CHAIN (0 gas, 0 tx)
  if (body.action === "sign") {
    const targets =
      body.agentIndex === "all"
        ? staged.participants.filter((p) => p.kind === "builtin")
        : typeof body.agentIndex === "number" && [0, 1, 2].includes(body.agentIndex)
          ? staged.participants.filter((p) => p.kind === "builtin" && p.builtInIndex === body.agentIndex)
          : null;
    if (!targets) return NextResponse.json({ error: "Invalid agentIndex (0, 1, 2, or 'all')." }, { status: 400 });

    try {
      await Promise.all(
        targets.map(async (p) => {
          if (p.pledge || p.builtInIndex === undefined) return;
          const agent = cfg.agents![p.builtInIndex];
          const sig = await agent.signTypedData(
            checkoutTypedData(aevumTestnet.id, TUSD8_ADDRESS, {
              from: agent.address,
              to: cfg.contract,
              value: p.amount,
              validAfter: staged.validAfter,
              validBefore: staged.validBefore,
              nonce: p.nonce,
            })
          );
          const { v, r, s, yParity } = parseSignature(sig);
          p.pledge = {
            payer: agent.address,
            amount: p.amount,
            validAfter: staged.validAfter,
            validBefore: staged.validBefore,
            v: v !== undefined ? Number(v) : 27 + (yParity ?? 0),
            r,
            s,
            sigPreview: `${sig.slice(0, 10)}…${sig.slice(-6)}`,
          };
        })
      );
      return NextResponse.json({ staged: serializeStaged(staged) });
    } catch (e) {
      return NextResponse.json({ error: explain(e) }, { status: 400 });
    }
  }

  // 3. ATTACH A CUSTOM BROWSER AGENT'S OFF-CHAIN SIGNATURE (0 gas, 0 tx)
  if (body.action === "submitCustomPledge") {
    if (typeof body.payer !== "string" || !isAddress(body.payer) || typeof body.signature !== "string" || !isHex(body.signature)) {
      return NextResponse.json({ error: "Invalid payer address or EIP-3009 signature." }, { status: 400 });
    }
    const p = staged.participants.find((x) => x.kind === "custom" && x.address.toLowerCase() === body.payer!.toLowerCase());
    if (!p) return NextResponse.json({ error: "Custom agent is not part of this staged pool." }, { status: 404 });
    try {
      const { v, r, s, yParity } = parseSignature(body.signature as Hex);
      p.pledge = {
        payer: p.address,
        amount: p.amount,
        validAfter: staged.validAfter,
        validBefore: staged.validBefore,
        v: v !== undefined ? Number(v) : 27 + (yParity ?? 0),
        r,
        s,
        sigPreview: `${body.signature.slice(0, 10)}…${body.signature.slice(-6)}`,
      };
      return NextResponse.json({ staged: serializeStaged(staged) });
    } catch {
      return NextResponse.json({ error: "Malformed EIP-3009 signature." }, { status: 400 });
    }
  }

  // 4. ANY GAS-FUNDED BUILT-IN AGENT REVOKES ON-CHAIN
  if (body.action === "revoke") {
    if (typeof body.agentIndex !== "number" || ![0, 1, 2].includes(body.agentIndex)) {
      return NextResponse.json({ error: "Invalid agentIndex (0, 1, or 2)." }, { status: 400 });
    }
    const p = staged.participants.find((x) => x.kind === "builtin" && x.builtInIndex === body.agentIndex);
    if (!p) return NextResponse.json({ error: "That agent is not part of this pool." }, { status: 404 });
    if (p.revoked) {
      return NextResponse.json({ staged: serializeStaged(staged), revokeTxHash: p.revokeTxHash, blockNumber: p.revokeBlock });
    }
    if (limited(`demo-tx:${ip}`, 8)) return NextResponse.json({ error: "On-chain demo rate limit hit. Wait a minute." }, { status: 429 });
    if (demoInFlight) return NextResponse.json({ error: "Another demo transaction is settling. Retry in a few seconds." }, { status: 409 });

    demoInFlight = true;
    let demoSlotClaimed = false;
    try {
      const agent = cfg.agents[body.agentIndex];
      const gas = await client.getBalance({ address: agent.address });
      if (gas < MIN_REVOKE_GAS) {
        return NextResponse.json(
          { error: `${AGENT_NAMES[body.agentIndex]} holds ${Number(formatEther(gas)).toFixed(4)} tQDAY. Copy its address and send tQDAY gas to enable on-chain revocation.` },
          { status: 400 }
        );
      }
      if (!claimDemoSlot()) return NextResponse.json({ error: "Demo daily transaction limit reached." }, { status: 429 });
      demoSlotClaimed = true;
      const w = createWalletClient({ account: agent, chain: aevumTestnet, transport });
      const rCall = { account: agent, address: cfg.contract, abi: zeroLockSplitAbi, functionName: "revokePledge", args: [staged.id] } as const;
      await client.simulateContract(rCall);
      const revokeTxHash = await w.writeContract({ ...rCall, type: "legacy" });
      const rRec = await client.waitForTransactionReceipt({ hash: revokeTxHash });
      if (rRec.status !== "success") throw new Error("Revocation transaction reverted on-chain.");
      p.revoked = true;
      p.revokeTxHash = revokeTxHash;
      p.revokeBlock = rRec.blockNumber.toString();
      return NextResponse.json({ staged: serializeStaged(staged), revokeTxHash, blockNumber: p.revokeBlock });
    } catch (e) {
      if (demoSlotClaimed) demoSentToday = Math.max(0, demoSentToday - 1);
      return NextResponse.json({ error: explain(e) }, { status: 400 });
    } finally {
      demoInFlight = false;
    }
  }

  // 5. RECORD A VERIFIED CUSTOM BROWSER AGENT ON-CHAIN REVOCATION
  if (body.action === "markCustomRevoked") {
    if (typeof body.payer !== "string" || !isAddress(body.payer) || typeof body.txHash !== "string" || !isHex(body.txHash) || body.txHash.length !== 66) {
      return NextResponse.json({ error: "Invalid payer or revoke txHash." }, { status: 400 });
    }
    const p = staged.participants.find((x) => x.kind === "custom" && x.address.toLowerCase() === body.payer!.toLowerCase());
    if (!p) return NextResponse.json({ error: "Custom agent is not in this staged pool." }, { status: 404 });
    try {
      const rec = await client.getTransactionReceipt({ hash: body.txHash as Hex });
      if (
        rec.status !== "success" ||
        rec.from.toLowerCase() !== p.address.toLowerCase() ||
        rec.to?.toLowerCase() !== cfg.contract.toLowerCase()
      ) {
        return NextResponse.json({ error: "Revocation receipt did not match this agent and contract." }, { status: 400 });
      }
      p.revoked = true;
      p.revokeTxHash = body.txHash as Hex;
      p.revokeBlock = rec.blockNumber.toString();
      return NextResponse.json({ staged: serializeStaged(staged) });
    } catch (e) {
      return NextResponse.json({ error: explain(e) }, { status: 400 });
    }
  }

  // 6. SETTLE OR VERIFY ON-CHAIN REJECTION (tamper / revoke / partial / full atomic tx)
  if (body.action === "settle") {
    const active = staged.participants.filter((p): p is StagedParticipant & { pledge: StagedPledge } => p.pledge !== null);
    if (active.length === 0) {
      return NextResponse.json({ error: "Sign at least one participant off-chain before testing settlement." }, { status: 400 });
    }
    const contractPledges = active.map(({ pledge: { payer, amount, validAfter, validBefore, v, r, s } }) => ({
      payer, amount, validAfter, validBefore, v, r, s,
    }));

    const revokedEntry = staged.participants.find((p) => p.revoked);
    const tamper = Boolean(body.tamperMerchant);
    const signedSum = active.reduce((sum, p) => sum + p.amount, 0n);
    const shouldSimulateReject = tamper || Boolean(revokedEntry) || active.length < staged.participants.length || signedSum !== staged.pool.targetAmount;

    if (shouldSimulateReject) {
      try {
        const before = await balances(client, builtInAddrs, cfg.merchant);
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
        const scenario = tamper ? "tamper" : revokedEntry ? "revoke" : "partial";
        return NextResponse.json({
          scenario,
          blocked: true,
          poolId: staged.id,
          signedCount: active.length,
          totalCount: staged.participants.length,
          attemptedMerchant: tamper ? attacker : undefined,
          revokeTxHash: revokedEntry?.revokeTxHash,
          blockNumber: revokedEntry?.revokeBlock,
          revertReason,
          balancesBefore: before,
          balancesAfter: before,
          staged: serializeStaged(staged),
        });
      } catch (e) {
        return NextResponse.json({ error: explain(e) }, { status: 400 });
      }
    }

    if (limited(`demo-tx:${ip}`, 8)) return NextResponse.json({ error: "On-chain demo rate limit hit. Wait a minute." }, { status: 429 });
    if (demoInFlight) return NextResponse.json({ error: "Another demo transaction is settling. Retry in a few seconds." }, { status: 409 });

    demoInFlight = true;
    let demoSlotClaimed = false;
    try {
      const before = await balances(client, builtInAddrs, cfg.merchant);
      const call = { account: cfg.relayer, address: cfg.contract, abi: zeroLockSplitAbi, functionName: "settlePool", args: [staged.pool, contractPledges] } as const;
      await client.simulateContract(call);
      if (!claimDemoSlot()) return NextResponse.json({ error: "Demo daily transaction limit reached." }, { status: 429 });
      demoSlotClaimed = true;
      const relayerWallet = createWalletClient({ account: cfg.relayer, chain: aevumTestnet, transport });
      const txHash = await relayerWallet.writeContract({ ...call, type: "legacy" });
      const receipt = await client.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") throw new Error("Settlement transaction reverted on-chain.");
      staged.settled = true;
      const after = await balances(client, builtInAddrs, cfg.merchant);
      return NextResponse.json({
        scenario: "settle",
        blocked: false,
        poolId: staged.id,
        txHash,
        blockNumber: receipt.blockNumber.toString(),
        agentsOnly: staged.pool.agentsOnly,
        targetTotal: formatUnits(staged.pool.targetAmount, TUSD8_DECIMALS),
        participantCount: active.length,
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
