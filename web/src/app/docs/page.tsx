import { addressUrl, TUSD8_ADDRESS, ZEROLOCK_AEVUM_ADDRESS, ZEROLOCK_AEVUM_DEPLOY_BLOCK } from "@aevum-kit/aevum";

export default function DocsPage() {
  return (
    <main className="shell stack" style={{ gap: 20, paddingBottom: 48 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">Architecture &amp; Verification · QDay Aevum (44005)</p>
          <h1>How ZeroLock Split Works</h1>
          <p className="lede">
            Zero-custody N-to-1 stablecoin pooling built on tUSD8 EIP-3009 signed authorizations, atomic settlement, packed on-chain receipts, and instant revocation.
          </p>
        </div>
      </div>

      <section className="card stack">
        <h2>Why ZeroLock Split?</h2>
        <p className="fine">
          Traditional group-pay and crowdfunding contracts lock funds on-chain upfront, charge gas to every backer, and force manual refunds if a goal fails. ZeroLock Split keeps 100% of tUSD8 inside participants&apos; wallets while commitments collect off-chain—then pulls up to 25 shares and pays the merchant in one atomic relayer transaction. If the deadline passes unmet, zero transactions hit Aevum and zero refunds are required.
        </p>
      </section>

      <section className="card stack">
        <h2>Security &amp; Trust Controls</h2>
        <div className="lines">
          <div className="line"><span><strong>Deterministic Pool Binding</strong></span><span className="fine">poolId hashes contract, chainId, merchant, targetAmount, deadline, salt, agentsOnly &amp; feeBps (&le; 500 bps)</span></div>
          <div className="line"><span><strong>Anti-Tamper Nonces</strong></span><span className="fine">EIP-3009 nonce = keccak256(contract, poolId, payer); altering merchant, amount, or fee fails</span></div>
          <div className="line"><span><strong>Instant Sovereignty</strong></span><span className="fine">revokePledge(poolId) voids a signature on-chain before settlement and triggers atomic rollback</span></div>
          <div className="line"><span><strong>On-Chain Receipts &amp; 402 Gate</strong></span><span className="fine">3-slot receiptOf[poolId] powers GET /api/resource?poolId= verification</span></div>
          <div className="line"><span><strong>Self-Asserted Agent Registry</strong></span><span className="fine">agentsOnly pools filter for wallets registered via registerAgent() / deactivateAgent()</span></div>
        </div>
      </section>

      <section className="card stack">
        <h2>Verified Aevum Testnet Proof (v2)</h2>
        <div className="lines">
          <div className="line"><span>ZeroLockSplit v2 (Verified)</span><a className="mono" href={addressUrl(ZEROLOCK_AEVUM_ADDRESS)} target="_blank" rel="noreferrer">{ZEROLOCK_AEVUM_ADDRESS} ↗</a></div>
          <div className="line"><span>tUSD8 Token (6 decimals)</span><a className="mono" href={addressUrl(TUSD8_ADDRESS)} target="_blank" rel="noreferrer">{TUSD8_ADDRESS} ↗</a></div>
          <div className="line"><span>Deploy Block / EVM</span><span className="mono">{ZEROLOCK_AEVUM_DEPLOY_BLOCK.toString()} · Shanghai EVM (solc 0.8.24)</span></div>
          <div className="line"><span>HTTP-402 Receipt Gate</span><a className="mono" href="/api/resource?poolId=0x0000000000000000000000000000000000000000000000000000000000000000" target="_blank" rel="noreferrer">/api/resource?poolId=… ↗</a></div>
          <div className="line"><span>Live Settlements &amp; Revocations</span><a className="mono" href="/activity">View Activity Feed →</a></div>
        </div>
      </section>
    </main>
  );
}
