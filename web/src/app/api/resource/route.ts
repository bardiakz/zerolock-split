import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, getAddress, http } from "viem";
import { aevumTestnet, ZEROLOCK_AEVUM_ADDRESS, zeroLockSplitAbi } from "@aevum-kit/aevum";

const MIN_REQUIRED_AMOUNT = 30_000n;

export async function GET(req: NextRequest) {
  const poolId = req.nextUrl.searchParams.get("poolId");
  if (!poolId || !/^0x[0-9a-fA-F]{64}$/.test(poolId)) {
    return NextResponse.json({ error: "Provide ?poolId=0x<64-hex-chars>" }, { status: 400 });
  }
  const rawMerchant = process.env.DEMO_MERCHANT_ADDRESS?.trim();
  if (!rawMerchant) {
    return NextResponse.json({ error: "Merchant receipt gate is not configured." }, { status: 503 });
  }
  let expectedMerchant: `0x${string}`, zeroLockAddress: `0x${string}`;
  try {
    expectedMerchant = getAddress(rawMerchant);
    zeroLockAddress = getAddress((process.env.NEXT_PUBLIC_ZEROLOCK_AEVUM ?? ZEROLOCK_AEVUM_ADDRESS).trim());
  } catch {
    return NextResponse.json({ error: "Merchant receipt gate is misconfigured." }, { status: 503 });
  }

  try {
    const client = createPublicClient({
      chain: aevumTestnet,
      transport: http(process.env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info"),
    });
    const [merchant, settledAt, participantCount, relayer, merchantAmount, relayerFee] =
      await client.readContract({
        address: zeroLockAddress,
        abi: zeroLockSplitAbi,
        functionName: "receiptOf",
        args: [poolId as `0x${string}`],
      });

    if (merchant === "0x0000000000000000000000000000000000000000") {
      return NextResponse.json(
        { status: 402, error: "Payment Required", reason: "Pool is not settled on-chain yet.", poolId, expectedMerchant, contract: zeroLockAddress },
        { status: 402 }
      );
    }
    if (getAddress(merchant) !== expectedMerchant) {
      return NextResponse.json(
        { status: 402, error: "Payment Required", reason: "Pool paid a different merchant address.", poolId, actualMerchant: merchant, expectedMerchant, contract: zeroLockAddress },
        { status: 402 }
      );
    }
    if (merchantAmount < MIN_REQUIRED_AMOUNT) {
      return NextResponse.json(
        { status: 402, error: "Payment Required", reason: "Settled amount is below 0.03 tUSD8 (30000).", poolId, merchantAmount: merchantAmount.toString(), minRequiredAmount: MIN_REQUIRED_AMOUNT.toString(), expectedMerchant, contract: zeroLockAddress },
        { status: 402 }
      );
    }

    return NextResponse.json({
      unlocked: true,
      poolId,
      onChainReceipt: {
        merchant,
        relayer,
        merchantAmount: merchantAmount.toString(),
        relayerFee: relayerFee.toString(),
        participantCount: Number(participantCount),
        settledAt: Number(settledAt),
      },
      resource: { dataset: "qday-aevum-liquidity-feed-v1", verified: true },
      note: "Demo receipt gate verifies on-chain SettlementReceipt; production endpoints bind poolId to a session or payer signature.",
    });
  } catch {
    return NextResponse.json({ error: "RPC receipt verification temporarily unavailable." }, { status: 502 });
  }
}
