import { HomeDemos } from "@/components/HomeDemos";

export default function HomePage() {
  return (
    <main className="shell stack" style={{ gap: 24, paddingBottom: 48 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">QDay Aevum Builder Challenge · EIP-3009 Atomic Pooling</p>
          <h1>ZeroLock Split</h1>
          <p className="lede">
            Zero-custody group payments and AI agent swarm pooling in tUSD8. Participants sign off-chain with zero locked funds and zero gas—settling atomically in one transaction or expiring cleanly with zero refunds.
          </p>
        </div>
      </div>

      <section
        className="card info"
        aria-label="How ZeroLock Split Works"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 16,
          padding: "16px 20px",
        }}
      >
        <div>
          <p className="eyebrow" style={{ marginBottom: 4 }}>1 · Off-Chain Pledges (0 Gas)</p>
          <p className="fine">Up to 25 payers sign EIP-3009 authorizations bound to deterministic pool terms. Funds never leave wallets.</p>
        </div>
        <div>
          <p className="eyebrow" style={{ marginBottom: 4 }}>2 · 1 Atomic Relayer Tx</p>
          <p className="fine">One relayer call pulls every share straight to the merchant—or reverts all-or-nothing if any pledge was revoked.</p>
        </div>
        <div>
          <p className="eyebrow" style={{ marginBottom: 4 }}>3 · On-Chain 402 Receipt</p>
          <p className="fine">Packed 3-slot SettlementReceipt unlocks HTTP-402 APIs and datasets with zero extra transactions.</p>
        </div>
      </section>

      <HomeDemos />
    </main>
  );
}
