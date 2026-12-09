import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, getAddress, http, parseAbi } from "viem";
import { aevumTestnet } from "@aevum-kit/aevum";

const RECEIPT_ABI = parseAbi([
  "function receiptOf(bytes32 id) view returns (address merchant, uint64 settledAt, uint16 participantCount, address relayer, uint128 merchantAmount, uint128 relayerFee)",
]);
const MIN_REQUIRED_AMOUNT = 30_000n;
const DEFAULT_ZEROLOCK_ADDRESS = "0xfcC7B2d75489E6108a25FCBc633B0CDd23c66914";

export async function GET(req: NextRequest) {
  const poolId = req.nextUrl.searchParams.get("poolId");
  if (!poolId || !/^0x[0-9a-fA-F]{64}$/.test(poolId)) {
    return NextResponse.json({ error: "Provide ?poolId=0x<64-hex-chars>" }, { status: 400 });
  }
  const expectedMerchant = process.env.DEMO_MERCHANT_ADDRESS
    ? getAddress(process.env.DEMO_MERCHANT_ADDRESS)
    : null;
  const zeroLockAddress = getAddress(
    (process.env.NEXT_PUBLIC_ZEROLOCK_AEVUM ?? DEFAULT_ZEROLOCK_ADDRESS).trim()
  );

  try {
    const client = createPublicClient({
      chain: aevumTestnet,
      transport: http(process.env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info"),
    });
    const [merchant, settledAt, participantCount, relayer, merchantAmount, relayerFee] =
      await client.readContract({
        address: zeroLockAddress,
        abi: RECEIPT_ABI,
        functionName: "receiptOf",
        args: [poolId as `0x${string}`],
      });
    const merchantMatches = !expectedMerchant || getAddress(merchant) === expectedMerchant;
    if (
      merchant === "0x0000000000000000000000000000000000000000" ||
      merchantAmount < MIN_REQUIRED_AMOUNT ||
      !merchantMatches
    ) {
      return NextResponse.json(
        { status: 402, error: "Payment Required", poolId, contract: zeroLockAddress },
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
    });
  } catch (err) {
    return NextResponse.json(
      { error: "RPC verification failed", detail: String(err) },
      { status: 502 }
    );
  }
}
