import { addressUrl, TUSD8_ADDRESS, txUrl, ZEROLOCK_AEVUM_ADDRESS, ZEROLOCK_AEVUM_DEPLOY_BLOCK } from "@aevum-kit/aevum";

export default function DocsPage() {
  return (
    <main className="shell stack" style={{ gap: 20, paddingBottom: 48 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">Architecture &amp; Verification · QDay Aevum (44005)</p>
          <h1>How ZeroLock Split Works</h1>
          <p className="lede">
            Zero-custody N-to-1 stablecoin pooling built on tUSD8 EIP-3009 signed authorizations, atomic settlement, and on-chain revocation.
          </p>
        </div>
      </div>

      <section className="card stack">
        <h2>Why ZeroLock Split?</h2>
        <p className="fine">
          Traditional group-pay and crowdfunding contracts lock funds on-chain upfront, charge gas to every backer, and force manual refunds if a goal fails. ZeroLock Split keeps 100% of tUSD8 inside participants&apos; wallets while commitments collect off-chain—then pulls every share and pays the merchant in one atomic relayer transaction. If the deadline passes unmet, zero transactions hit Aevum and zero refunds are required.
        </p>
      </section>

      <section className="card stack">
        <h2>Security &amp; Trust Controls</h2>
        <div className="lines">
          <div className="line"><span><strong>Deterministic Pool Binding</strong></span><span className="fine">poolId hashes contract, chainId, merchant, targetAmount, deadline, salt &amp; agentsOnly</span></div>
          <div className="line"><span><strong>Anti-Tamper Nonces</strong></span><span className="fine">EIP-3009 nonce = keccak256(contract, poolId, payer); altering merchant or amount fails</span></div>
          <div className="line"><span><strong>Instant Sovereignty</strong></span><span className="fine">revokePledge(poolId) voids a signature on-chain and triggers atomic rollback</span></div>
          <div className="line"><span><strong>AI Agent Registry</strong></span><span className="fine">agentsOnly pools enforce on-chain agent registration (registerAgent)</span></div>
        </div>
      </section>

      <section className="card stack">
        <h2>Verified Aevum Testnet Proof</h2>
        <div className="lines">
          <div className="line"><span>ZeroLockSplit (Verified)</span><a className="mono" href={addressUrl(ZEROLOCK_AEVUM_ADDRESS)} target="_blank" rel="noreferrer">{ZEROLOCK_AEVUM_ADDRESS} ↗</a></div>
          <div className="line"><span>tUSD8 Token (6 decimals)</span><a className="mono" href={addressUrl(TUSD8_ADDRESS)} target="_blank" rel="noreferrer">{TUSD8_ADDRESS} ↗</a></div>
          <div className="line"><span>Deploy Block / EVM</span><span className="mono">{ZEROLOCK_AEVUM_DEPLOY_BLOCK.toString()} · Shanghai EVM (solc 0.8.24)</span></div>
          <div className="line"><span>Live 3-Agent Atomic Settlement</span><a className="mono" href={txUrl("0x000e7b110e9484da882839cbb7af10a5ea623790b31cb418e77069bd3d22afb5")} target="_blank" rel="noreferrer">0x000e…afb5 ↗</a></div>
          <div className="line"><span>Live On-Chain Pledge Revocation</span><a className="mono" href={txUrl("0xbcee88cfee41be17add21b4bada1060abc3b8011034fc0fea4766e87839350a7")} target="_blank" rel="noreferrer">0xbcee…50a7 ↗</a></div>
        </div>
      </section>
    </main>
  );
}
