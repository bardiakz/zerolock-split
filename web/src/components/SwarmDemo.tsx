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

export function SwarmDemo() {
  const [busy, setBusy] = useState<Scenario | null>(null);
  const [result, setResult] = useState<DemoResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const status = useQuery({
    queryKey: ["demo-swarm-status"],
    queryFn: async () => (await fetch("/api/demo-swarm")).json() as Promise<DemoStatus>,
  });

  async function run(scenario: Scenario) {
    setBusy(scenario); setErr(null); setResult(null);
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

  const d = status.data;
  return (
    <section className="card stack" aria-label="Live AI Swarm Demo">
      <div className="row-between">
        <div>
          <p className="eyebrow">No Wallet Needed · Live on Aevum Testnet (44005)</p>
          <h2>3-Agent Atomic Swarm Settlement</h2>
        </div>
        {d?.agentsOnly && <span className="tag">Agents-Only Gate Active</span>}
      </div>
      <p className="fine">
        Three registered AI agents sign off-chain EIP-3009 pledges ({d?.sharePerAgent ?? "0.01"} tUSD8 each). Zero funds lock upfront; one relayer tx settles all 3 atomically—or reverts cleanly if any agent revokes or a relayer tampers with the merchant.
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
          {busy === "settle" ? "Settling on Aevum…" : `Settle 3-Agent Pool (${d?.targetTotal ?? "0.03"} tUSD8)`}
        </button>
        <button type="button" className="btn warn" disabled={!d?.enabled || busy !== null} onClick={() => run("revoke")}>
          {busy === "revoke" ? "Revoking & Testing…" : "Safety Test: Revoke & Block"}
        </button>
        <button type="button" className="btn" disabled={!d?.enabled || busy !== null} onClick={() => run("tamper")}>
          {busy === "tamper" ? "Simulating Attack…" : "Safety Test: Tampered Merchant"}
        </button>
      </div>

      {err && <div className="notice bad" role="alert"><strong>Error</strong><span>{err}</span></div>}

      {result && !result.blocked && result.txHash && (
        <div className="notice good" role="status">
          <div className="row-between">
            <strong>Settled {result.targetTotal} tUSD8 atomically in block {result.blockNumber}</strong>
            <a href={txUrl(result.txHash)} target="_blank" rel="noreferrer">View on Explorer ↗</a>
          </div>
          <span className="mono" style={{ fontSize: 12 }}>
            Pool: {short(result.poolId)} · Merchant: {result.balancesBefore?.merchant} → {result.balancesAfter?.merchant} tUSD8
          </span>
        </div>
      )}

      {result && result.blocked && (
        <div className="notice warn" role="status">
          <div className="row-between">
            <strong>{result.scenario === "revoke" ? "Blocked: Agent Beta Revoked On-Chain (0 tUSD8 Moved)" : "Blocked: Tampered Merchant Rejected On-Chain"}</strong>
            {result.revokeTxHash && <a href={txUrl(result.revokeTxHash)} target="_blank" rel="noreferrer">Revoke Tx ↗</a>}
          </div>
          <span style={{ fontSize: 13 }}>{result.revertReason}</span>
          <span className="mono" style={{ fontSize: 12 }}>
            Balances unchanged · Merchant stayed at {result.balancesAfter?.merchant} tUSD8
          </span>
        </div>
      )}

      {d?.contract && (
        <p className="fine">
          Verified contract: <a className="mono" href={addressUrl(d.contract)} target="_blank" rel="noreferrer">{d.contract}</a>
        </p>
      )}
    </section>
  );
}
