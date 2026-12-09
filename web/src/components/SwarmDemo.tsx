"use client";

import { addressUrl, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { short } from "@/lib/order";

interface DemoStatus {
  enabled: boolean; contract: string; relayer?: string; relayerGas?: string;
  merchant?: string; merchantBalance?: string; sharePerAgent?: string; targetTotal?: string;
  agentsOnly?: boolean;
  agents?: { name: string; address: string; agentId: string; balance: string }[];
}

interface StagedPledgeView {
  signed: boolean;
  sigPreview: string | null;
  noncePreview: string | null;
}

interface StagedPoolView {
  poolId: string;
  targetTotal: string;
  agentsOnly: boolean;
  deadline: string;
  revokedByBeta: boolean;
  revokeTxHash: string | null;
  revokeBlock: string | null;
  settled: boolean;
  pledges: StagedPledgeView[];
}

interface SettleResult {
  scenario: "settle" | "revoke" | "tamper" | "partial";
  blocked: boolean;
  poolId: string;
  txHash?: string;
  revokeTxHash?: string;
  blockNumber?: string;
  signedCount?: number;
  attemptedMerchant?: string;
  revertReason?: string;
  targetTotal?: string;
  balancesBefore?: { agents: string[]; merchant: string };
  balancesAfter?: { agents: string[]; merchant: string };
}

interface GateState {
  httpStatus: number;
  unlocked?: boolean;
  reason?: string;
  error?: string;
  onChainReceipt?: {
    merchant: string;
    relayer: string;
    merchantAmount: string;
    relayerFee: string;
    participantCount: number;
    settledAt: number;
  };
  resource?: { dataset: string; verified: boolean };
}

export function SwarmDemo() {
  const [staged, setStaged] = useState<StagedPoolView | null>(null);
  const [tamper, setTamper] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<SettleResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [gate, setGate] = useState<GateState | null>(null);
  const [checkingGate, setCheckingGate] = useState(false);
  const initialized = useRef(false);

  const status = useQuery({
    queryKey: ["demo-swarm-status"],
    queryFn: async () => (await fetch("/api/demo-swarm")).json() as Promise<DemoStatus>,
  });

  const createPool = useCallback(async () => {
    setBusy("Creating fresh poolId on Aevum…");
    setErr(null);
    setResult(null);
    setGate(null);
    setTamper(false);
    try {
      const res = await fetch("/api/demo-swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create" }),
      });
      const data = (await res.json()) as { staged?: StagedPoolView; error?: string };
      if (!res.ok || !data.staged) throw new Error(data.error ?? "Failed to stage pool.");
      setStaged(data.staged);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to initialize pool.");
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    if (status.data?.enabled && !initialized.current) {
      initialized.current = true;
      void createPool();
    }
  }, [status.data?.enabled, createPool]);

  async function signAgent(agentIndex: 0 | 1 | 2 | "all") {
    if (!staged) return;
    setBusy(agentIndex === "all" ? "Signing 3 off-chain EIP-3009 pledges (0 gas)…" : `Signing Agent #${agentIndex + 1} off-chain (0 gas)…`);
    setErr(null);
    setResult(null);
    setGate(null);
    try {
      const res = await fetch("/api/demo-swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sign", poolId: staged.poolId, agentIndex }),
      });
      const data = (await res.json()) as { staged?: StagedPoolView; error?: string };
      if (!res.ok || !data.staged) throw new Error(data.error ?? "Signing failed.");
      setStaged(data.staged);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Signing failed.");
    } finally {
      setBusy(null);
    }
  }

  async function revokeBeta() {
    if (!staged) return;
    setBusy("Broadcasting Agent Beta revokePledge() on Aevum…");
    setErr(null);
    setResult(null);
    setGate(null);
    try {
      const res = await fetch("/api/demo-swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke", poolId: staged.poolId }),
      });
      const data = (await res.json()) as { staged?: StagedPoolView; error?: string };
      if (!res.ok || !data.staged) throw new Error(data.error ?? "Revocation failed.");
      setStaged(data.staged);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Revocation failed.");
    } finally {
      setBusy(null);
    }
  }

  async function settlePool() {
    if (!staged) return;
    const label = tamper
      ? "Simulating rogue relayer merchant swap…"
      : staged.revokedByBeta
        ? "Testing settlement against Agent Beta's on-chain revocation…"
        : signedCount < 3
          ? `Testing incomplete pool (${signedCount}/3 signed) against targetAmount…`
          : "Broadcasting 1 atomic relayer tx on Aevum…";
    setBusy(label);
    setErr(null);
    setResult(null);
    setGate(null);
    try {
      const res = await fetch("/api/demo-swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "settle", poolId: staged.poolId, tamperMerchant: tamper }),
      });
      const data = (await res.json()) as SettleResult & { staged?: StagedPoolView; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? "Settlement failed.");
      if (data.staged) setStaged(data.staged);
      setResult(data);
      status.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Settlement failed.");
    } finally {
      setBusy(null);
    }
  }

  async function verifyGate(poolId: string) {
    setCheckingGate(true);
    try {
      const res = await fetch(`/api/resource?poolId=${encodeURIComponent(poolId)}`);
      const data = (await res.json()) as Omit<GateState, "httpStatus">;
      setGate({ httpStatus: res.status, ...data });
    } catch {
      setGate({ httpStatus: 0, error: "Could not reach /api/resource." });
    } finally {
      setCheckingGate(false);
    }
  }

  const d = status.data;
  const signedCount = staged ? staged.pledges.filter((p) => p.signed).length : 0;
  const pledgedUsd = (signedCount * 0.01).toFixed(2);
  const canSettle = Boolean(staged && !staged.settled && signedCount > 0 && busy === null);

  let settleBtnLabel = `Settle 3-Agent Pool Atomically (${d?.targetTotal ?? "0.03"} tUSD8 · 1 Tx)`;
  let settleBtnClass = "btn big";
  if (signedCount === 0) {
    settleBtnLabel = "Sign at least 1 agent above to test settlement";
  } else if (tamper) {
    settleBtnLabel = "Test Tampered Merchant (Expect Nonce Reject)";
    settleBtnClass = "btn big warn";
  } else if (staged?.revokedByBeta) {
    settleBtnLabel = "Test Settlement After Revoke (Expect Atomic Rollback)";
    settleBtnClass = "btn big warn";
  } else if (signedCount < 3) {
    settleBtnLabel = `Test Incomplete Pool (${signedCount}/3 Signed · Expect TargetMismatch)`;
    settleBtnClass = "btn big secondary";
  }

  return (
    <section className="card stack" aria-label="Live Interactive AI Swarm Demo">
      <div className="row-between">
        <div>
          <p className="eyebrow">Step-by-Step Live Demo · Zero Wallet Setup · Aevum Testnet (44005)</p>
          <h2>3-Agent Interactive Atomic Pool</h2>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {d?.agentsOnly && (
            <span
              className="tag"
              style={{ background: "var(--good-chip)", color: "var(--good)", border: "1px solid var(--good-line)" }}
            >
              Agents-Only Gate Active
            </span>
          )}
          <button type="button" className="btn secondary small" disabled={busy !== null || !d?.enabled} onClick={createPool}>
            ↻ New Pool
          </button>
        </div>
      </div>

      {staged && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row-between">
            <span className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
              Active Pool ID: <strong style={{ color: "var(--text)" }}>{short(staged.poolId)}</strong> · Target: {staged.targetTotal} tUSD8
            </span>
            <span className="mono" style={{ fontSize: 12, color: signedCount === 3 ? "var(--good)" : "var(--text-muted)" }}>
              {signedCount}/3 signed ({pledgedUsd} / {staged.targetTotal} tUSD8 pledged · 0 tUSD8 locked)
            </span>
          </div>
          <div className="progress" aria-label="Off-chain pledge progress">
            <span style={{ width: `${(signedCount / 3) * 100}%`, background: staged.revokedByBeta ? "var(--warn)" : signedCount === 3 ? "var(--good)" : "var(--accent)" }} />
          </div>
        </div>
      )}

      {d?.agents && (
        <div className="lines">
          {d.agents.map((a, idx) => {
            const pledge = staged?.pledges[idx];
            const isBeta = idx === 1;
            const isRevoked = isBeta && Boolean(staged?.revokedByBeta);
            return (
              <div
                key={a.address}
                className="line"
                style={{
                  padding: "10px 12px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--surface-2)",
                  border: `1px solid ${isRevoked ? "var(--warn-line)" : pledge?.signed ? "var(--good-line)" : "var(--line)"}`,
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span>
                    <strong>{a.name}</strong>{" "}
                    <span className="tag">Agent #{a.agentId}</span>
                  </span>
                  <span className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    {short(a.address)} · Balance: <strong style={{ color: "var(--text)" }}>{Number(a.balance).toFixed(2)} tUSD8</strong>
                    {pledge?.sigPreview && ` · Sig ${pledge.sigPreview}`}
                  </span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {isRevoked ? (
                    <span className="tag" style={{ background: "var(--warn-chip)", color: "var(--warn)", border: "1px solid var(--warn-line)" }}>
                      Revoked On-Chain
                    </span>
                  ) : pledge?.signed ? (
                    <span className="tag" style={{ background: "var(--good-chip)", color: "var(--good)", border: "1px solid var(--good-line)" }}>
                      Signed Off-Chain (0 gas)
                    </span>
                  ) : (
                    <span className="tag">Unsigned</span>
                  )}

                  {!pledge?.signed && !staged?.settled && (
                    <button
                      type="button"
                      className="btn secondary small"
                      disabled={!staged || busy !== null}
                      onClick={() => signAgent(idx as 0 | 1 | 2)}
                    >
                      Sign 0.01
                    </button>
                  )}

                  {isBeta && pledge?.signed && !staged?.revokedByBeta && !staged?.settled && (
                    <button
                      type="button"
                      className="btn warn small"
                      disabled={busy !== null}
                      onClick={revokeBeta}
                    >
                      Revoke On-Chain
                    </button>
                  )}

                  {isRevoked && staged?.revokeTxHash && (
                    <a href={txUrl(staged.revokeTxHash)} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
                      Revoke Tx ↗
                    </a>
                  )}
                </div>
              </div>
            );
          })}

          <div className="line" style={{ padding: "8px 12px" }}>
            <span>Merchant Treasury ({d.merchant ? short(d.merchant) : "—"})</span>
            <span className="mono"><strong>{Number(d.merchantBalance ?? 0).toFixed(2)} tUSD8</strong></span>
          </div>
        </div>
      )}

      {staged && !staged.settled && (
        <div className="stack" style={{ gap: 12 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <button
              type="button"
              className="btn secondary small"
              disabled={busy !== null || signedCount === 3}
              onClick={() => signAgent("all")}
            >
              {signedCount === 3 ? "All 3 Agents Signed Off-Chain" : "Quick Action: Sign All 3 Off-Chain (0 Gas)"}
            </button>

            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                fontSize: 13,
                color: tamper ? "var(--warn)" : "var(--text-muted)",
                cursor: "pointer",
                padding: "6px 10px",
                borderRadius: 8,
                border: `1px solid ${tamper ? "var(--warn-line)" : "var(--line)"}`,
                background: tamper ? "var(--warn-bg)" : "transparent",
              }}
            >
              <input
                type="checkbox"
                checked={tamper}
                disabled={busy !== null}
                onChange={(e) => setTamper(e.target.checked)}
              />
              Simulate Rogue Relayer (swap merchant → <code>0x0000…dEaD</code>)
            </label>
          </div>

          <button type="button" className={settleBtnClass} disabled={!canSettle} onClick={settlePool}>
            {settleBtnLabel}
          </button>
        </div>
      )}

      {busy && (
        <div className="notice" role="status" style={{ background: "var(--surface-info)", borderColor: "var(--line-info)" }}>
          <strong>In Progress</strong>
          <span className="fine">{busy}</span>
        </div>
      )}

      {err && <div className="notice bad" role="alert"><strong>Error</strong><span>{err}</span></div>}

      {result && !result.blocked && result.txHash && (
        <div className="notice good stack" role="status" style={{ gap: 10 }}>
          <div className="row-between">
            <strong>Settled {result.targetTotal} tUSD8 atomically in block {result.blockNumber} (1 tx · 0 agent gas)</strong>
            <a href={txUrl(result.txHash)} target="_blank" rel="noreferrer">View on Explorer ↗</a>
          </div>
          <span className="mono" style={{ fontSize: 12 }}>
            Pool: {short(result.poolId)} · Merchant: {result.balancesBefore?.merchant} → {result.balancesAfter?.merchant} tUSD8
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, paddingTop: 4 }}>
            <button
              type="button"
              className="btn small"
              disabled={checkingGate}
              onClick={() => verifyGate(result.poolId)}
            >
              {checkingGate ? "Reading receiptOf()…" : "Verify HTTP-402 Resource Gate"}
            </button>
            <a href={`/api/resource?poolId=${result.poolId}`} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>
              Open Raw 402 JSON ↗
            </a>
          </div>
        </div>
      )}

      {result && result.blocked && (
        <div className="notice warn stack" role="status" style={{ gap: 10 }}>
          <div className="row-between">
            <strong>
              {result.scenario === "revoke"
                ? "Blocked: Agent Beta Revoked On-Chain (0 tUSD8 Moved)"
                : result.scenario === "tamper"
                  ? "Blocked: Tampered Merchant Rejected On-Chain (0 tUSD8 Moved)"
                  : `Blocked: Incomplete Pool (${result.signedCount}/3 Signed · TargetMismatch)`}
            </strong>
            {result.revokeTxHash && <a href={txUrl(result.revokeTxHash)} target="_blank" rel="noreferrer">Revoke Tx ↗</a>}
          </div>
          <span style={{ fontSize: 13 }}>{result.revertReason}</span>
          <span className="mono" style={{ fontSize: 12 }}>
            Balances unchanged · Merchant stayed at {result.balancesAfter?.merchant} tUSD8
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, paddingTop: 4 }}>
            <button
              type="button"
              className="btn secondary small"
              disabled={checkingGate}
              onClick={() => verifyGate(result.poolId)}
            >
              {checkingGate ? "Reading receiptOf()…" : "Test HTTP-402 Gate (Expect 402 Reject)"}
            </button>
            <a href={`/api/resource?poolId=${result.poolId}`} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>
              Open Raw 402 JSON ↗
            </a>
          </div>
        </div>
      )}

      {gate && (
        <div className={`notice ${gate.unlocked ? "good" : "warn"} stack`} role="status" style={{ gap: 6 }}>
          <div className="row-between">
            <strong>
              {gate.unlocked
                ? `HTTP ${gate.httpStatus} OK · Resource Unlocked via On-Chain Receipt`
                : `HTTP ${gate.httpStatus} Payment Required · Gate Blocked Access`}
            </strong>
            {result?.poolId && (
              <a href={`/api/resource?poolId=${result.poolId}`} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
                /api/resource ↗
              </a>
            )}
          </div>
          {gate.unlocked && gate.onChainReceipt ? (
            <span className="mono" style={{ fontSize: 12 }}>
              Dataset: {gate.resource?.dataset} · Receipt: {gate.onChainReceipt.participantCount} participants · {(Number(gate.onChainReceipt.merchantAmount) / 1e6).toFixed(2)} tUSD8 to {short(gate.onChainReceipt.merchant)}
            </span>
          ) : (
            <span className="fine" style={{ fontSize: 13 }}>
              {gate.reason ?? gate.error ?? "No valid on-chain SettlementReceipt found for this pool."}
            </span>
          )}
        </div>
      )}

      {d?.contract && (
        <p className="fine">
          Verified v2 contract: <a className="mono" href={addressUrl(d.contract)} target="_blank" rel="noreferrer">{d.contract}</a>
        </p>
      )}
    </section>
  );
}
