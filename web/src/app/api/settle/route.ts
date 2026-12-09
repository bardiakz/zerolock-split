import { NextResponse } from "next/server";
import {
  BaseError, createPublicClient, createWalletClient, http,
  isAddress, isHex, parseSignature, type Address, type Hex,
} from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { aevumFork, isAnvilAccount, localAnvil, zeroLockSplitAbi } from "@aevum-kit/aevum";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { explain } from "@/lib/errors";

export const runtime = "nodejs";
const PER_IP_PER_MINUTE = 10;
const PER_PAYER_PER_MINUTE = 6;
const IN_FLIGHT_MS = 120_000;
const rawDailyLimit = process.env.RELAYER_DAILY_TX_LIMIT?.trim() ?? "";
const DAILY_TX_LIMIT = /^[1-9]\d*$/.test(rawDailyLimit) ? Number(rawDailyLimit) : 300;
const rawMinTarget = process.env.RELAYER_MIN_TARGET?.trim() ?? "";
const MIN_TARGET_AMOUNT = /^\d+$/.test(rawMinTarget) ? BigInt(rawMinTarget) : 1000n;
const LOCAL_CHAINS = new Set<number>([localAnvil.id, aevumFork.id]);

let cachedRelayer: PrivateKeyAccount | null | undefined;
function getRelayer(): PrivateKeyAccount | undefined {
  if (cachedRelayer !== undefined) return cachedRelayer ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedRelayer = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  return cachedRelayer ?? undefined;
}

function usable(account: PrivateKeyAccount | undefined, net: Network): PrivateKeyAccount | undefined {
  if (!account) return undefined;
  if (isAnvilAccount(account.address) && !LOCAL_CHAINS.has(net.chain.id)) return undefined;
  return account;
}

const hits = new Map<string, number[]>();
const inFlight = new Map<string, number>();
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

let day = "";
let sentToday = 0;
function reserveDailySlot(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; sentToday = 0; }
  if (sentToday >= DAILY_TX_LIMIT) return false;
  sentToday++;
  return true;
}

function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });
const networkFor = (chainId: unknown) =>
  chainId === undefined || chainId === null || chainId === "" ? defaultNetwork : networkByChainId(Number(chainId));

export async function GET(req: Request) {
  const net = networkFor(new URL(req.url).searchParams.get("chainId"));
  const account = net ? usable(getRelayer(), net) : undefined;
  return NextResponse.json({ enabled: Boolean(account && net?.zeroLock), relayer: account?.address ?? null, zeroLock: net?.zeroLock ?? null });
}

export async function POST(req: Request) {
  if (limited(`ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute.", 429);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return fail("Invalid JSON."); }

  const net = networkFor(body.chainId);
  if (!net || !net.zeroLock) return fail("ZeroLockSplit is not configured for this network.", 503);
  const account = usable(getRelayer(), net);
  if (!account) return fail("Relayer is not configured on this network.", 503);

  const rawPool = body.pool as Record<string, unknown> | undefined;
  const rawPledges = body.pledges;
  if (!rawPool || !Array.isArray(rawPledges) || rawPledges.length === 0 || rawPledges.length > 25) {
    return fail("Malformed pool or pledges (must contain 1-25 pledges).");
  }
  const rawFee = rawPool.feeBps ?? 0;
  if (
    !(typeof rawPool.merchant === "string" && isAddress(rawPool.merchant)) ||
    !isUint(rawPool.targetAmount) ||
    !isUint(rawPool.deadline) ||
    !(typeof rawPool.salt === "string" && isHex(rawPool.salt) && rawPool.salt.length === 66) ||
    typeof rawPool.agentsOnly !== "boolean" ||
    typeof rawFee !== "number" || !Number.isInteger(rawFee) || rawFee < 0 || rawFee > 500
  ) {
    return fail("Malformed pool parameters or invalid feeBps (0-500 integer).");
  }

  const targetAmount = BigInt(rawPool.targetAmount);
  if (targetAmount < MIN_TARGET_AMOUNT) return fail(`Target amount below relayer minimum (${MIN_TARGET_AMOUNT}).`);

  const pool = {
    merchant: rawPool.merchant as Address,
    targetAmount,
    deadline: BigInt(rawPool.deadline),
    salt: rawPool.salt as Hex,
    agentsOnly: rawPool.agentsOnly,
    feeBps: rawFee,
  };

  const pledges = [];
  for (const item of rawPledges) {
    const p = item as Record<string, unknown>;
    if (!(typeof p.payer === "string" && isAddress(p.payer)) || !isUint(p.amount) || !isUint(p.validAfter) || !isUint(p.validBefore) || !(typeof p.signature === "string" && isHex(p.signature))) {
      return fail("Malformed pledge entry.");
    }
    let v: bigint | undefined, r: Hex, s: Hex, yParity: number | undefined;
    try { ({ v, r, s, yParity } = parseSignature(p.signature as Hex)); } catch { return fail(`Invalid signature for payer ${p.payer}.`); }
    pledges.push({ payer: p.payer as Address, amount: BigInt(p.amount), validAfter: BigInt(p.validAfter), validBefore: BigInt(p.validBefore), v: v !== undefined ? Number(v) : 27 + (yParity ?? 0), r, s });
  }

  const transport = http(undefined, { retryCount: 4, retryDelay: 500 });
  const client = createPublicClient({ chain: net.chain, transport });
  const wallet = createWalletClient({ account, chain: net.chain, transport });

  let lockedId: string | undefined;
  let slotReserved = false;
  try {
    const id = await client.readContract({ address: net.zeroLock, abi: zeroLockSplitAbi, functionName: "poolId", args: [pool] });
    const now = Date.now();
    for (const [k, ts] of inFlight) if (now - ts >= IN_FLIGHT_MS) inFlight.delete(k);
    if (inFlight.has(id)) return fail("Settlement already in flight for this pool.", 409);
    inFlight.set(id, now);
    lockedId = id;

    const call = { account, address: net.zeroLock, abi: zeroLockSplitAbi, functionName: "settlePool", args: [pool, pledges] } as const;
    await client.simulateContract(call);

    for (const p of pledges) {
      if (limited(`payer:${p.payer.toLowerCase()}`, PER_PAYER_PER_MINUTE)) {
        inFlight.delete(id);
        return fail("Payer rate limit exceeded.", 429);
      }
    }
    if (!reserveDailySlot()) {
      inFlight.delete(id);
      return fail("Relayer reached its daily transaction cap.", 503);
    }
    slotReserved = true;

    const hash = await wallet.writeContract({ ...call, type: "legacy" });
    return NextResponse.json({ hash, poolId: id });
  } catch (e) {
    if (lockedId) inFlight.delete(lockedId);
    if (slotReserved) sentToday = Math.max(0, sentToday - 1);
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) return fail("The relayer is out of tQDAY gas.", 503);
    return fail(explain(e));
  }
}
