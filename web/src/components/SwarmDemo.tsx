"use client";

import { addressUrl, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { short } from "@/lib/order";

type Scenario = "settle" | "revoke" | "tamper";
interface DemoStatus {
  enabled: boolean; contract: string; relayer?: string; relayerGas?: string;
  merchant?: string; merchantBalance?: string; sharePerAgent?: string; targetTotal?: string;
  agentsOnly?: boolean;
  agents?: { name: string; address: string; agentId: string; balance: string }[];
}
interface DemoResult {
  scenario: Scenario; blocked: boolean; poolId: string; txHash?: string; revokeTxHash?: string;
  blockNumber?: string; revokedBy?: string; attemptedMerchant?: string; revertReason?: string;
  targetTotal?: string; error?: string;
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

const BUSY_TEXT: Record<Scenario, string> = {
  settle: "Signing 3 off-chain EIP-3009 pledges → Broadcasting 1 atomic relayer tx on Aevum…",
  revoke: "Signing 3 pledges → Broadcasting Agent Beta on-chain revokePledge() → Simulating blocked settlement…",
  tamper: "Signing 3 pledges for legitimate merchant → Simulating rogue relayer merchant swap…",
};

export function SwarmDemo() {
  const [busy, setBusy] = useState<Scenario | null>(null);
  const [result, setResult] = useState<DemoResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [gate, setGate] = useState<GateState | null>(null);
  const [checkingGate, setCheckingGate] = useState(false);

  const status = useQuery({
    queryKey: ["demo-swarm-status"],
    queryFn: async () => (await fetch("/api/demo-swarm")).json() as Promise<DemoStatus>,
  });

  async function run(scenario: Scenario) {
    setBusy(scenario); setErr(null); setResult(null); setGate(null);
    try {
      const res = await fetch("/api/demo-swarm", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario }),
      });
      const data = (await res.json()) as DemoResult;
      if (!res.ok || data.error) throw new Error(data.error ?? "Demo call failed.");
      setResult(data);
      status.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Request failed.");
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
  return (
    <section className="card stack" aria-label="Live AI Swarm Demo">
      <div className="row-between">
        <div>
          <p className="eyebrow">End-to-End Live Demo · Zero Wallet Setup · Aevum Testnet (44005)</p>
          <h2>3-Agent Atomic Swarm Settlement</h2>
        </div>
        {d?.agentsOnly && (
          <span
            className="tag"
            style={{ background: "var(--good-chip)", color: "var(--good)", border: "1px solid var(--good-line)" }}
          >
            Agents-Only Gate Active
          </span>
        )}
      </div>
      <p className="fine">
        Clicking <strong>Settle 3-Agent Pool</strong> runs the complete lifecycle automatically: Agents Alpha, Beta, and Gamma sign off-chain EIP-3009 pledges ({d?.sharePerAgent ?? "0.01"} tUSD8 each, 0 gas), and one relayer transaction settles all 3 atomically to the Merchant Treasury.
      </p>

      {d?.agents && (
        <div className="lines">
          {d.agents.map((a) => (
            <div key={a.address} className="line">
              <span><strong>{a.name}</strong> <span className="tag">Agent #{a.agentId}</span></span>
              <span className="mono">{short(a.address)} · <strong>{Number(a.balance).toFixed(2)} tUSD8</strong></span>
            </div>
          ))}
          <div className="rule" />
          <div className="line">
            <span>Merchant Treasury ({d.merchant ? short(d.merchant) : "—"})</span>
            <span className="mono"><strong>{Number(d.merchantBalance ?? 0).toFixed(2)} tUSD8</strong></span>
          </div>
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        <button type="button" className="btn big" disabled={!d?.enabled || busy !== null} onClick={() => run("settle")}>
          {busy === "settle" ? "Settling on Aevum…" : `Settle 3-Agent Pool (${d?.targetTotal ?? "0.03"} tUSD8 · 1 Tx)`}
        </button>
        <button type="button" className="btn warn" disabled={!d?.enabled || busy !== null} onClick={() => run("revoke")}>
          {busy === "revoke" ? "Revoking & Testing…" : "Safety Test: Revoke & Block"}
        </button>
        <button type="button" className="btn" disabled={!d?.enabled || busy !== null} onClick={() => run("tamper")}>
          {busy === "tamper" ? "Simulating Attack…" : "Safety Test: Tampered Merchant"}
        </button>
      </div>

      <p className="fine" style={{ fontSize: 12, color: "var(--text-muted)" }}>
        <strong>Revoke &amp; Block</strong> sends a real on-chain <code>revokePledge</code> tx from Agent Beta and proves atomic rollback. <strong>Tampered Merchant</strong> simulates a rogue relayer swapping the payee address and proves nonce tamper rejection.
      </p>

      {busy && (
        <div className="notice" role="status" style={{ background: "var(--surface-info)", borderColor: "var(--line-info)" }}>
          <strong>In Progress</strong>
          <span className="fine">{BUSY_TEXT[busy]}</span>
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
            <a
              href={`/api/resource?poolId=${result.poolId}`}
              target="_blank"
              rel="noreferrer"
              style={{ fontSize: 13 }}
            >
              Open Raw 402 JSON ↗
            </a>
          </div>
        </div>
      )}

      {result && result.blocked && (
        <div className="notice warn stack" role="status" style={{ gap: 10 }}>
          <div className="row-between">
            <strong>{result.scenario === "revoke" ? "Blocked: Agent Beta Revoked On-Chain (0 tUSD8 Moved)" : "Blocked: Tampered Merchant Rejected On-Chain"}</strong>
            {result.revokeTxHash && <a href={txUrl(result.revokeTxHash)} target="_blank" rel="noreferrer">Revoke Tx ↗</a>}
          </div>
          <span style={{ fontSize: 13 }}>{result.revertReason}</span>
          <span className="mono" style={{ fontSize: 12 }}>
            Balances unchanged · Merchant stayed at {result.balancesAfter?.merchant} tUSD8
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, paddingTop: 4 }}>
            <button
              type="button"
              className="btn small"
              disabled={checkingGate}
              onClick={() => verifyGate(result.poolId)}
            >
              {checkingGate ? "Reading receiptOf()…" : "Test HTTP-402 Gate (Expect 402 Reject)"}
            </button>
            <a
              href={`/api/resource?poolId=${result.poolId}`}
              target="_blank"
              rel="noreferrer"
              style={{ fontSize: 13 }}
            >
              Open Raw 402 JSON ↗
            </a>
          </div>
        </div>
      )}

      {gate && (
        <div
          className={`notice ${gate.unlocked ? "good" : "warn"} stack`}
          role="status"
          style={{ gap: 6 }}
        >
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
