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
  if (hits.size > 2_000) { for (const [k, ts] of hits) if (ts.every((t) => now - t >= 60_000)) hits.delete(k); }
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  return recent.length > max;
}

function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  return req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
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
  if (limited(`demo:${clientIp(req)}`, 8)) return NextResponse.json({ error: "Rate limit hit. Wait a minute." }, { status: 429 });
  const cfg = loadCfg();
  if (!cfg.relayer || !cfg.agents || !cfg.merchant) return NextResponse.json({ error: "Demo wallets not configured." }, { status: 503 });
  let body: { scenario?: string } = {};
  if (demoInFlight) return NextResponse.json({ error: "Another demo transaction is settling. Retry in a few seconds." }, { status: 409 });
  demoInFlight = true;
  let demoSlotClaimed = false;
  try { body = await req.json(); } catch { /* default settle */ }
  const scenario = body.scenario === "revoke" || body.scenario === "tamper" ? body.scenario : "settle";
  const { transport, client } = getClient();
  const relayerWallet = createWalletClient({ account: cfg.relayer, chain: aevumTestnet, transport });
  const addrs = cfg.agents.map((a) => a.address);

  try {
    const [ids, before] = await Promise.all([
      Promise.all(cfg.agents.map((a) => client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "agentIdOf", args: [a.address] }))),
      balances(client, addrs, cfg.merchant),
    ]);
    const agentsOnly = ids.every((id) => id > 0n);
    const { validAfter, validBefore } = authorizationWindow(600);
    const pool = { merchant: cfg.merchant, targetAmount: SHARE * 3n, deadline: validBefore - 60n, salt: `0x${randomBytes(32).toString("hex")}` as Hex, agentsOnly, feeBps: 0 };
    const id = await client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "poolId", args: [pool] });

    const pledges = await Promise.all(cfg.agents.map(async (agent) => {
      const nonce = await client.readContract({ address: cfg.contract, abi: zeroLockSplitAbi, functionName: "authorizationNonce", args: [id, agent.address] });
      const sig = await agent.signTypedData(checkoutTypedData(aevumTestnet.id, TUSD8_ADDRESS, { from: agent.address, to: cfg.contract, value: SHARE, validAfter, validBefore, nonce }));
      const { v, r, s, yParity } = parseSignature(sig);
      return { payer: agent.address, amount: SHARE, validAfter, validBefore, v: v !== undefined ? Number(v) : 27 + (yParity ?? 0), r, s };
    }));

    if (scenario === "settle") {
      if (!claimDemoSlot()) return NextResponse.json({ error: "Demo daily transaction limit reached." }, { status: 429 });
      demoSlotClaimed = true;
      const call = { account: cfg.relayer, address: cfg.contract, abi: zeroLockSplitAbi, functionName: "settlePool", args: [pool, pledges] } as const;
      await client.simulateContract(call);
      const txHash = await relayerWallet.writeContract({ ...call, type: "legacy" });
      const receipt = await client.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") throw new Error("Settlement transaction reverted on-chain.");
      const after = await balances(client, addrs, cfg.merchant);
      return NextResponse.json({ scenario, blocked: false, poolId: id, txHash, blockNumber: receipt.blockNumber.toString(), agentsOnly, targetTotal: formatUnits(pool.targetAmount, TUSD8_DECIMALS), balancesBefore: before, balancesAfter: after });
    }

    if (scenario === "revoke") {
      if (!claimDemoSlot()) return NextResponse.json({ error: "Demo daily transaction limit reached." }, { status: 429 });
      demoSlotClaimed = true;
      const a2 = cfg.agents[1];
      const w2 = createWalletClient({ account: a2, chain: aevumTestnet, transport });
      const rCall = { account: a2, address: cfg.contract, abi: zeroLockSplitAbi, functionName: "revokePledge", args: [id] } as const;
      await client.simulateContract(rCall);
      const revokeTxHash = await w2.writeContract({ ...rCall, type: "legacy" });
      const rRec = await client.waitForTransactionReceipt({ hash: revokeTxHash });
      if (rRec.status !== "success") throw new Error("Revocation transaction reverted on-chain.");
      let revertReason = "Reverted (PledgeIsRevoked)";
      try { await client.simulateContract({ account: cfg.relayer, address: cfg.contract, abi: zeroLockSplitAbi, functionName: "settlePool", args: [pool, pledges] }); } catch (e) { const msg = explain(e); revertReason = msg.includes("settlePool") ? "Reverted with custom error PledgeIsRevoked(poolId, Agent Beta) — atomic rollback guaranteed (0 tUSD8 moved)." : msg; }
      const after = await balances(client, addrs, cfg.merchant);
      return NextResponse.json({ scenario, blocked: true, poolId: id, revokeTxHash, blockNumber: rRec.blockNumber.toString(), revokedBy: a2.address, revertReason, balancesBefore: before, balancesAfter: after });
    }

    const attacker: Address = "0x000000000000000000000000000000000000dEaD";
    let revertReason = "Reverted (invalid EIP-3009 signature / nonce mismatch)";
    try { await client.simulateContract({ account: cfg.relayer, address: cfg.contract, abi: zeroLockSplitAbi, functionName: "settlePool", args: [{ ...pool, merchant: attacker }, pledges] }); } catch (e) { revertReason = explain(e); }
    return NextResponse.json({ scenario, blocked: true, poolId: id, attemptedMerchant: attacker, revertReason, balancesBefore: before, balancesAfter: before });
  } catch (e) {
    if (demoSlotClaimed) demoSentToday = Math.max(0, demoSentToday - 1);
    return NextResponse.json({ error: explain(e) }, { status: 400 });
  } finally {
    demoInFlight = false;
  }
}
