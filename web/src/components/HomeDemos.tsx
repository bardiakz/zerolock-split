"use client";

import { useState } from "react";
import { SwarmDemo } from "@/components/SwarmDemo";
import { WalletSplit } from "@/components/WalletSplit";

export function HomeDemos() {
  const [mode, setMode] = useState<"swarm" | "wallet">("swarm");

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div
        role="tablist"
        aria-label="ZeroLock Split Demo Modes"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
          gap: 10,
          padding: 6,
          borderRadius: "var(--radius)",
          background: "var(--surface)",
          border: "1px solid var(--line)",
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "swarm"}
          onClick={() => setMode("swarm")}
          style={{
            padding: "12px 16px",
            borderRadius: "var(--radius-sm)",
            border: mode === "swarm" ? "1px solid var(--accent)" : "1px solid transparent",
            background: mode === "swarm" ? "var(--accent-soft)" : "transparent",
            color: mode === "swarm" ? "var(--text)" : "var(--text-muted)",
            cursor: "pointer",
            textAlign: "left",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          <span style={{ fontWeight: 600 }}>Demo 1 · 3-Agent Swarm (No Wallet Needed)</span>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Interactive flow: customize target/shares, sign off-chain, revoke, or settle in 1 tx
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === "wallet"}
          onClick={() => setMode("wallet")}
          style={{
            padding: "12px 16px",
            borderRadius: "var(--radius-sm)",
            border: mode === "wallet" ? "1px solid var(--accent)" : "1px solid transparent",
            background: mode === "wallet" ? "var(--accent-soft)" : "transparent",
            color: mode === "wallet" ? "var(--text)" : "var(--text-muted)",
            cursor: "pointer",
            textAlign: "left",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          <span style={{ fontWeight: 600 }}>Demo 2 · Your Connected Wallet (1-of-1 Sandbox)</span>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Optional manual flow: sign in MetaMask (0 gas), revoke, or relay
          </span>
        </button>
      </div>

      {mode === "swarm" ? <SwarmDemo /> : <WalletSplit />}
    </div>
  );
}
