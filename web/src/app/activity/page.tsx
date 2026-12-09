"use client";

import { addressUrl, getLogsChunked, TUSD8_DECIMALS, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { formatUnits, parseAbiItem } from "viem";
import { usePublicClient } from "wagmi";
import { useNetwork } from "@/lib/network";
import { short } from "@/lib/order";

const POOL_SETTLED = parseAbiItem(
  "event PoolSettled(bytes32 indexed poolId, address indexed merchant, address indexed relayer, uint256 merchantAmount, uint256 relayerFee, uint256 participantCount)",
);
const PLEDGE_REVOKED = parseAbiItem(
  "event PledgeRevoked(bytes32 indexed poolId, address indexed payer)",
);
const GATE_MIN_AMOUNT = 30_000n;

export default function ActivityPage() {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id });

  const feed = useQuery({
    queryKey: ["zerolock-activity", net.chain.id, net.zeroLock],
    enabled: Boolean(client && net.zeroLock),
    queryFn: async () => {
      const c = client as unknown as Parameters<typeof getLogsChunked>[0];
      const latest = await c.getBlockNumber();
      const fromBlock = net.deployBlock ?? (latest > 2000n ? latest - 2000n : 0n);
      const [settled, revoked] = await Promise.all([
        getLogsChunked(c, { address: net.zeroLock!, event: POOL_SETTLED, fromBlock, toBlock: latest }),
        getLogsChunked(c, { address: net.zeroLock!, event: PLEDGE_REVOKED, fromBlock, toBlock: latest }),
      ]);
      const items = [
        ...settled.map((l) => {
          const count = l.args.participantCount ?? 0n;
          const merchantAmt = l.args.merchantAmount ?? 0n;
          const total = merchantAmt + (l.args.relayerFee ?? 0n);
          return {
            kind: "Settled" as const,
            block: l.blockNumber ?? 0n,
            logIndex: l.logIndex ?? 0,
            tx: l.transactionHash,
            poolId: l.args.poolId ?? "0x",
            meetsGateMin: merchantAmt >= GATE_MIN_AMOUNT,
            detail: `${formatUnits(total, TUSD8_DECIMALS)} tUSD8 · ${count.toString()} ${count === 1n ? "participant" : "participants"} → ${short(l.args.merchant ?? "")}`,
          };
        }),
        ...revoked.map((l) => ({
          kind: "Revoked" as const,
          block: l.blockNumber ?? 0n,
          logIndex: l.logIndex ?? 0,
          tx: l.transactionHash,
          poolId: l.args.poolId ?? "0x",
          meetsGateMin: false,
          detail: `Pledge revoked by ${short(l.args.payer ?? "")}`,
        })),
      ];
      return items.sort((a, b) => (b.block !== a.block ? (b.block > a.block ? 1 : -1) : b.logIndex - a.logIndex));
    },
  });

  return (
    <main className="shell stack" style={{ gap: 20, paddingBottom: 48 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">On-Chain Audit Trail · Chunked 1,000-Block Logs</p>
          <h1>ZeroLock Activity</h1>
          <p className="lede">
            Live settlements and revocations read directly from{" "}
            {net.zeroLock ? <a className="mono" href={addressUrl(net.zeroLock)} target="_blank" rel="noreferrer">{short(net.zeroLock)}</a> : "ZeroLockSplit"}.
            Each settled row represents 1 atomic relayer transaction.
          </p>
        </div>
      </div>

      <section className="card stack">
        <div className="row-between">
          <h2>Recent Events</h2>
          <button type="button" className="btn secondary small" disabled={feed.isFetching} onClick={() => feed.refetch()}>{feed.isFetching ? "Refreshing…" : "↻ Refresh"}</button>
        </div>
        {feed.isLoading && <p className="fine">Scanning blocks from {net.deployBlock?.toString() ?? "deploy"}…</p>}
        {feed.error && <div className="notice bad"><strong>Could not load logs</strong><span>{String(feed.error)}</span></div>}
        {feed.data && feed.data.length === 0 && <p className="fine">No settlements or revocations yet—run the live 3-Agent Swarm Demo on the Split Pool tab!</p>}
        {feed.data && feed.data.length > 0 && (
          <div className="lines">
            {feed.data.map((item, i) => (
              <div key={`${item.tx}-${i}`} className="line">
                <span>
                  <span
                    className="tag"
                    style={
                      item.kind === "Settled"
                        ? { marginRight: 8, background: "var(--good-chip)", color: "var(--good)", border: "1px solid var(--good-line)" }
                        : { marginRight: 8, background: "var(--warn-chip)", color: "var(--warn)", border: "1px solid var(--warn-line)" }
                    }
                  >
                    {item.kind}
                  </span>
                  <strong>{item.detail}</strong>
                  <span className="mono" style={{ marginLeft: 8, color: "var(--text-muted)", fontSize: 12 }}>
                    pool {short(item.poolId)} · block {item.block.toString()}
                  </span>
                </span>
                <span style={{ display: "flex", gap: 12 }}>
                  {item.kind === "Settled" && (
                    <a
                      href={`/api/resource?poolId=${item.poolId}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: item.meetsGateMin ? "var(--good)" : "var(--warn)" }}
                    >
                      {item.meetsGateMin ? "Verify 402 Unlock ↗" : "Test 402 Reject ↗"}
                    </a>
                  )}
                  {net.hasExplorer && item.tx && (
                    <a href={txUrl(item.tx)} target="_blank" rel="noreferrer">Explorer ↗</a>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
