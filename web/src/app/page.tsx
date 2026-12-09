import { SwarmDemo } from "@/components/SwarmDemo";
import { WalletSplit } from "@/components/WalletSplit";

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

      <SwarmDemo />
      <WalletSplit />
    </main>
  );
}
