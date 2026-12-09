"use client";

import {
  addressUrl, aevumTestnet, checkoutTypedData, erc20Abi,
  TUSD8_ADDRESS, TUSD8_DECIMALS, txUrl, zeroLockSplitAbi,
} from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createPublicClient, createWalletClient, formatEther, formatUnits,
  http, parseUnits, type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { explain } from "@/lib/errors";
import { short } from "@/lib/order";

const CUSTOM_AGENTS_STORAGE_KEY = "zerolock_custom_agents_v1";
const MIN_REVOKE_GAS = 500_000_000_000_000n;
const GATE_MIN_AMOUNT = 30_000n;

interface DemoAgent {
  name: string;
  address: Address;
  agentId: string;
  balance: string;
  gasBalance: string;
  canRevoke: boolean;
}

interface DemoStatus {
  enabled: boolean;
  contract: Address;
  relayer?: Address;
  relayerGas?: string;
  merchant?: Address;
  merchantBalance?: string;
  sharePerAgent?: string;
  targetTotal?: string;
  agentsOnly?: boolean;
  agents?: DemoAgent[];
}

interface CustomAgent {
  id: string;
  name: string;
  address: Address;
  privateKey: Hex;
  included: boolean;
  shareStr: string;
}

interface StagedParticipantView {
  kind: "builtin" | "custom";
  builtInIndex: number | null;
  address: Address;
  amount: string;
  amountFormatted: string;
  nonce: Hex;
  signed: boolean;
  sigPreview: string | null;
  revoked: boolean;
  revokeTxHash: string | null;
  revokeBlock: string | null;
}

interface StagedPoolView {
  poolId: Hex;
  targetAmount: string;
  targetTotal: string;
  agentsOnly: boolean;
  deadline: string;
  validAfter: string;
  validBefore: string;
  settled: boolean;
  participants: StagedParticipantView[];
}

interface SettleResult {
  scenario: "settle" | "revoke" | "tamper" | "partial";
  blocked: boolean;
  poolId: string;
  txHash?: string;
  revokeTxHash?: string;
  blockNumber?: string;
  signedCount?: number;
  totalCount?: number;
  participantCount?: number;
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

const smallInputStyle = {
  width: 82,
  padding: "5px 8px",
  borderRadius: 8,
  border: "1px solid var(--line-strong)",
  background: "var(--bg)",
  color: "var(--text)",
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  textAlign: "right" as const,
};

function parseShareOrNull(raw: string): bigint | null {
  const s = raw.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) return null;
  try { return parseUnits(s, TUSD8_DECIMALS); } catch { return null; }
}

export function SwarmDemo() {
  const [builtInShares, setBuiltInShares] = useState<[string, string, string]>(["0.01", "0.01", "0.01"]);
  const [targetStr, setTargetStr] = useState("0.03");
  const [manualTarget, setManualTarget] = useState(false);
  const [customAgents, setCustomAgents] = useState<CustomAgent[]>([]);
  const [newAgentName, setNewAgentName] = useState("");
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);
  const [staged, setStaged] = useState<StagedPoolView | null>(null);
  const [dirtyConfig, setDirtyConfig] = useState(false);
  const [tamper, setTamper] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<SettleResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [gate, setGate] = useState<GateState | null>(null);
  const [checkingGate, setCheckingGate] = useState(false);
  const initialized = useRef(false);

  const aevumClient = useMemo(
    () => createPublicClient({ chain: aevumTestnet, transport: http() }),
    []
  );

  const sumSharesUnits = useMemo(() => {
    let total = 0n;
    for (const s of builtInShares) total += parseShareOrNull(s) ?? 0n;
    for (const ca of customAgents) if (ca.included) total += parseShareOrNull(ca.shareStr) ?? 0n;
    return total;
  }, [builtInShares, customAgents]);

  useEffect(() => {
    if (!manualTarget) setTargetStr(formatUnits(sumSharesUnits, TUSD8_DECIMALS));
  }, [manualTarget, sumSharesUnits]);

  // Load saved browser-local custom agents after hydration
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(CUSTOM_AGENTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as CustomAgent[];
        if (Array.isArray(parsed)) setCustomAgents(parsed);
      }
    } catch { /* ignore storage errors */ }
  }, []);

  function persistCustomAgents(next: CustomAgent[]) {
    setCustomAgents(next);
    try {
      window.localStorage.setItem(CUSTOM_AGENTS_STORAGE_KEY, JSON.stringify(next));
    } catch { /* ignore storage errors */ }
  }

  const status = useQuery({
    queryKey: ["demo-swarm-status"],
    queryFn: async () => (await fetch("/api/demo-swarm")).json() as Promise<DemoStatus>,
  });

  const customBalances = useQuery({
    queryKey: ["custom-agent-balances", customAgents.map((a) => a.address).join(","), status.data?.contract ?? ""],
    enabled: customAgents.length > 0,
    queryFn: async () => {
      const map: Record<string, { balance: string; gasBalance: string; canRevoke: boolean; agentId: string }> = {};
      await Promise.all(
        customAgents.map(async (a) => {
          const [tBal, gBal, agentId] = await Promise.all([
            aevumClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [a.address] }),
            aevumClient.getBalance({ address: a.address }),
            status.data?.contract
              ? aevumClient.readContract({ address: status.data.contract, abi: zeroLockSplitAbi, functionName: "agentIdOf", args: [a.address] })
              : Promise.resolve(0n),
          ]);
          map[a.address.toLowerCase()] = {
            balance: formatUnits(tBal, TUSD8_DECIMALS),
            gasBalance: Number(formatEther(gBal)).toFixed(4),
            canRevoke: gBal >= MIN_REVOKE_GAS,
            agentId: agentId.toString(),
          };
        })
      );
      return map;
    },
  });

  async function copyAddress(addr: string) {
    try {
      await navigator.clipboard.writeText(addr);
      setCopiedAddr(addr);
      window.setTimeout(() => setCopiedAddr((cur) => (cur === addr ? null : cur)), 1600);
    } catch { /* clipboard unavailable */ }
  }

  const createPool = useCallback(
    async (sharesOverride?: [string, string, string], customOverride?: CustomAgent[]) => {
      const targetShares = sharesOverride ?? builtInShares;
      const targetCustom = customOverride ?? customAgents;

      const parsedBuiltIn: string[] = [];
      for (let i = 0; i < 3; i++) {
        const val = parseShareOrNull(targetShares[i]);
        if (val === null) { setErr(`Invalid tUSD8 amount for Agent #${i + 1}.`); return; }
        parsedBuiltIn.push(val.toString());
      }

      const parsedCustom: { address: Address; amount: string }[] = [];
      for (const ca of targetCustom) {
        if (!ca.included) continue;
        const val = parseShareOrNull(ca.shareStr);
        if (val === null || val <= 0n) { setErr(`Invalid tUSD8 amount for ${ca.name}.`); return; }
        parsedCustom.push({ address: ca.address, amount: val.toString() });
      }

      const parsedTarget = manualTarget ? parseShareOrNull(targetStr) : null;
      if (manualTarget && (parsedTarget === null || parsedTarget <= 0n)) {
        setErr("Invalid custom Pool Target amount.");
        return;
      }
      setBusy("Staging fresh poolId on Aevum (0 gas)…");
      setErr(null);
      setResult(null);
      setGate(null);
      setTamper(false);
      try {
        const res = await fetch("/api/demo-swarm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "create", builtInShares: parsedBuiltIn, customParticipants: parsedCustom, ...(parsedTarget !== null ? { targetAmount: parsedTarget.toString() } : {}) }),
        });
        const data = (await res.json()) as { staged?: StagedPoolView; error?: string };
        if (!res.ok || !data.staged) throw new Error(data.error ?? "Failed to stage pool.");
        setStaged(data.staged);
        setDirtyConfig(false);
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Failed to initialize pool.");
      } finally {
        setBusy(null);
      }
    },
    [builtInShares, customAgents, manualTarget, targetStr]
  );

  useEffect(() => {
    if (status.data?.enabled && !initialized.current) {
      initialized.current = true;
      void createPool(["0.01", "0.01", "0.01"], []);
    }
  }, [status.data?.enabled, createPool]);

  function handleCreateCustomAgent() {
    const pk = generatePrivateKey();
    const acc = privateKeyToAccount(pk);
    const label = newAgentName.trim() || `Custom Agent #${customAgents.length + 1}`;
    const next: CustomAgent[] = [
      ...customAgents,
      { id: `${Date.now()}`, name: label, address: acc.address, privateKey: pk, included: false, shareStr: "0.01" },
    ];
    persistCustomAgents(next);
    setNewAgentName("");
  }

  function handleRemoveCustomAgent(id: string) {
    const target = customAgents.find((a) => a.id === id);
    const next = customAgents.filter((a) => a.id !== id);
    persistCustomAgents(next);
    if (target?.included) setDirtyConfig(true);
  }

  async function signBuiltIn(agentIndex: 0 | 1 | 2 | "all") {
    if (!staged) return;
    setBusy(agentIndex === "all" ? "Signing built-in agents off-chain (0 gas)…" : `Signing Agent #${agentIndex + 1} off-chain (0 gas)…`);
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

  async function signCustomAgent(ca: CustomAgent) {
    if (!staged || !status.data?.contract) return;
    const p = staged.participants.find((x) => x.kind === "custom" && x.address.toLowerCase() === ca.address.toLowerCase());
    if (!p) { setErr("Click 'Apply Shares (New Pool)' to include this custom agent in the active pool first."); return; }
    setBusy(`Signing ${ca.name} off-chain in browser (0 gas)…`);
    setErr(null);
    setResult(null);
    setGate(null);
    try {
      const acc = privateKeyToAccount(ca.privateKey);
      const signature = await acc.signTypedData(
        checkoutTypedData(aevumTestnet.id, TUSD8_ADDRESS, {
          from: acc.address,
          to: status.data.contract,
          value: BigInt(p.amount),
          validAfter: BigInt(staged.validAfter),
          validBefore: BigInt(staged.validBefore),
          nonce: p.nonce,
        })
      );
      const res = await fetch("/api/demo-swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "submitCustomPledge", poolId: staged.poolId, payer: acc.address, signature }),
      });
      const data = (await res.json()) as { staged?: StagedPoolView; error?: string };
      if (!res.ok || !data.staged) throw new Error(data.error ?? "Failed to attach signature.");
      setStaged(data.staged);
    } catch (e) {
      setErr(explain(e));
    } finally {
      setBusy(null);
    }
  }

  async function signAllParticipants() {
    if (!staged) return;
    await signBuiltIn("all");
    for (const ca of customAgents) {
      const p = staged.participants.find((x) => x.kind === "custom" && x.address.toLowerCase() === ca.address.toLowerCase());
      if (p && !p.signed) await signCustomAgent(ca);
    }
  }

  async function revokeBuiltIn(agentIndex: 0 | 1 | 2) {
    if (!staged) return;
    setBusy(`Broadcasting revokePledge() from Agent #${agentIndex + 1} on Aevum…`);
    setErr(null);
    setResult(null);
    setGate(null);
    try {
      const res = await fetch("/api/demo-swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke", poolId: staged.poolId, agentIndex }),
      });
      const data = (await res.json()) as { staged?: StagedPoolView; error?: string };
      if (!res.ok || !data.staged) throw new Error(data.error ?? "Revocation failed.");
      setStaged(data.staged);
      status.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Revocation failed.");
    } finally {
      setBusy(null);
    }
  }

  async function revokeCustomAgent(ca: CustomAgent) {
    if (!staged || !status.data?.contract) return;
    setBusy(`Broadcasting revokePledge() from ${ca.name} on Aevum…`);
    setErr(null);
    setResult(null);
    setGate(null);
    try {
      const acc = privateKeyToAccount(ca.privateKey);
      const wallet = createWalletClient({ account: acc, chain: aevumTestnet, transport: http() });
      const hash = await wallet.writeContract({
        address: status.data.contract,
        abi: zeroLockSplitAbi,
        functionName: "revokePledge",
        args: [staged.poolId],
        type: "legacy",
      });
      const receipt = await aevumClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("Revocation transaction reverted on-chain.");
      const res = await fetch("/api/demo-swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "markCustomRevoked", poolId: staged.poolId, payer: acc.address, txHash: hash }),
      });
      const data = (await res.json()) as { staged?: StagedPoolView; error?: string };
      if (!res.ok || !data.staged) throw new Error(data.error ?? "Failed to record revocation.");
      setStaged(data.staged);
      customBalances.refetch();
    } catch (e) {
      setErr(explain(e));
    } finally {
      setBusy(null);
    }
  }

  async function settlePool() {
    if (!staged) return;
    const anyRevoked = staged.participants.some((p) => p.revoked);
    const label = tamper
      ? "Simulating rogue relayer merchant swap…"
      : anyRevoked
        ? "Testing settlement against on-chain revocation…"
        : signedCount < totalParticipants
          ? `Testing incomplete pool (${signedCount}/${totalParticipants} signed) against targetAmount…`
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
      if (customAgents.length > 0) customBalances.refetch();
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
  const totalParticipants = staged?.participants.length ?? 0;
  const signedCount = staged ? staged.participants.filter((p) => p.signed).length : 0;
  const signedUnits = staged ? staged.participants.filter((p) => p.signed).reduce((s, p) => s + BigInt(p.amount), 0n) : 0n;
  const targetUnits = staged ? BigInt(staged.targetAmount) : 0n;
  const anyRevoked = Boolean(staged?.participants.some((p) => p.revoked));
  const meetsGateMin = targetUnits >= GATE_MIN_AMOUNT;
  const amountMismatch = signedUnits !== targetUnits;
  const canSettle = Boolean(staged && !staged.settled && !dirtyConfig && signedCount > 0 && busy === null);

  let settleBtnLabel = `Settle ${totalParticipants}-Agent Pool Atomically (${staged?.targetTotal ?? "0.03"} tUSD8 · 1 Tx)`;
  let settleBtnClass = "btn big";
  if (dirtyConfig) {
    settleBtnLabel = "Click 'Apply Pool (New ID)' above to lock your updated target/shares";
    settleBtnClass = "btn big secondary";
  } else if (signedCount === 0) {
    settleBtnLabel = "Sign at least 1 agent above to test settlement";
  } else if (tamper) {
    settleBtnLabel = "Test Tampered Merchant (Expect Nonce Reject)";
    settleBtnClass = "btn big warn";
  } else if (anyRevoked) {
    settleBtnLabel = "Test Settlement After Revoke (Expect Atomic Rollback)";
    settleBtnClass = "btn big warn";
  } else if (signedCount < totalParticipants || amountMismatch) {
    settleBtnLabel = `Test Incomplete Pool (${formatUnits(signedUnits, TUSD8_DECIMALS)} / ${staged?.targetTotal} tUSD8 · Expect TargetMismatch)`;
    settleBtnClass = "btn big secondary";
  }

  return (
    <section className="card stack" aria-label="Live Interactive AI Swarm Demo">
      <div className="row-between">
        <div>
          <p className="eyebrow">Interactive Pool Builder · Custom Shares &amp; Agents · Aevum (44005)</p>
          <h2>Multi-Agent Atomic Pool</h2>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {staged && (
            <span
              className="tag"
              style={
                staged.agentsOnly
                  ? { background: "var(--good-chip)", color: "var(--good)", border: "1px solid var(--good-line)" }
                  : { background: "var(--surface-2)", color: "var(--text-2)", border: "1px solid var(--line-strong)" }
              }
            >
              {staged.agentsOnly ? "Agents-Only Pool" : "Open Pool (Mixed/Custom)"}
            </span>
          )}
          <button
            type="button"
            className="btn secondary small"
            disabled={busy !== null}
            onClick={() => { status.refetch(); if (customAgents.length > 0) customBalances.refetch(); }}
          >
            ↻ Balances
          </button>
          <button
            type="button"
            className={`btn small ${dirtyConfig ? "" : "secondary"}`}
            disabled={busy !== null || !d?.enabled}
            onClick={() => createPool()}
          >
            {dirtyConfig ? "Apply Pool (New ID)" : "↻ New Pool"}
          </button>
        </div>
      </div>

      {staged && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row-between">
            <span className="mono" style={{ fontSize: 12, color: "var(--text-muted)", display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <span>Pool: <strong style={{ color: "var(--text)" }}>{short(staged.poolId)}</strong></span>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span>Target</span>
                <input
                  aria-label="Pool target in tUSD8"
                  value={targetStr}
                  disabled={busy !== null}
                  onChange={(e) => {
                    setManualTarget(true);
                    setTargetStr(e.target.value);
                    setDirtyConfig(true);
                  }}
                  style={smallInputStyle}
                />
                <span>tUSD8</span>
              </label>
              {manualTarget && (
                <button
                  type="button"
                  className="btn ghost small"
                  style={{ minHeight: 24, padding: "2px 8px", fontSize: 11 }}
                  disabled={busy !== null}
                  onClick={() => {
                    setManualTarget(false);
                    setTargetStr(formatUnits(sumSharesUnits, TUSD8_DECIMALS));
                    setDirtyConfig(true);
                  }}
                >
                  = Sum ({formatUnits(sumSharesUnits, TUSD8_DECIMALS)})
                </button>
              )}
              <span style={{ color: meetsGateMin ? "var(--good)" : "var(--warn)" }}>
                ({meetsGateMin ? "Unlocks 402 Gate" : "Under 0.03 · 402 Rejects"})
              </span>
            </span>
            <span className="mono" style={{ fontSize: 12, color: !amountMismatch ? "var(--good)" : "var(--text-muted)" }}>
              {signedCount}/{totalParticipants} signed ({formatUnits(signedUnits, TUSD8_DECIMALS)} / {staged.targetTotal} tUSD8 · 0 locked)
            </span>
          </div>
          <div className="progress" aria-label="Off-chain pledge progress">
            <span
              style={{
                width: `${targetUnits > 0n ? Math.min(100, Number((signedUnits * 100n) / targetUnits)) : 0}%`,
                background: anyRevoked ? "var(--warn)" : !amountMismatch ? "var(--good)" : "var(--accent)",
              }}
            />
          </div>
        </div>
      )}

      {/* Built-in Demo Agents */}
      {d?.agents && (
        <div className="lines">
          {d.agents.map((a, idx) => {
            const p = staged?.participants.find((x) => x.kind === "builtin" && x.builtInIndex === idx);
            return (
              <div
                key={a.address}
                className="line"
                style={{
                  padding: "10px 12px",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--surface-2)",
                  border: `1px solid ${p?.revoked ? "var(--warn-line)" : p?.signed ? "var(--good-line)" : "var(--line)"}`,
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <strong>{a.name}</strong>
                    <span className="tag">Agent #{a.agentId}</span>
                    <button
                      type="button"
                      className="btn ghost small"
                      style={{ minHeight: 24, padding: "2px 8px", fontSize: 11 }}
                      onClick={() => copyAddress(a.address)}
                      title={`Copy ${a.address} to recharge tUSD8 or tQDAY`}
                    >
                      {copiedAddr === a.address ? "✓ Copied" : `Copy ${short(a.address)}`}
                    </button>
                  </span>
                  <span className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    <strong style={{ color: "var(--text)" }}>{Number(a.balance).toFixed(3)} tUSD8</strong> · {a.gasBalance} tQDAY
                    {p?.sigPreview && ` · Sig ${p.sigPreview}`}
                  </span>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--text-muted)" }}>
                    <span>Share</span>
                    <input
                      aria-label={`${a.name} share in tUSD8`}
                      value={builtInShares[idx]}
                      disabled={busy !== null}
                      onChange={(e) => {
                        const next = [...builtInShares] as [string, string, string];
                        next[idx] = e.target.value;
                        setBuiltInShares(next);
                        setDirtyConfig(true);
                      }}
                      style={smallInputStyle}
                    />
                  </label>

                  {!p ? (
                    <span className="tag">Excluded (0)</span>
                  ) : p.revoked ? (
                    <>
                      <span className="tag" style={{ background: "var(--warn-chip)", color: "var(--warn)", border: "1px solid var(--warn-line)" }}>
                        Revoked On-Chain
                      </span>
                      {p.revokeTxHash && (
                        <a href={txUrl(p.revokeTxHash)} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>Tx ↗</a>
                      )}
                    </>
                  ) : p.signed ? (
                    <>
                      <span className="tag" style={{ background: "var(--good-chip)", color: "var(--good)", border: "1px solid var(--good-line)" }}>
                        Signed (0 gas)
                      </span>
                      {!staged?.settled && !dirtyConfig && (
                        <button
                          type="button"
                          className={`btn small ${a.canRevoke ? "warn" : "ghost"}`}
                          disabled={busy !== null || !a.canRevoke}
                          title={a.canRevoke ? "Broadcast revokePledge() on-chain from this agent" : "0 tQDAY gas — copy address and send tQDAY to enable on-chain revoke"}
                          onClick={() => revokeBuiltIn(idx as 0 | 1 | 2)}
                        >
                          {a.canRevoke ? "Revoke On-Chain" : "Needs tQDAY"}
                        </button>
                      )}
                    </>
                  ) : (
                    !staged?.settled && !dirtyConfig && (
                      <button
                        type="button"
                        className="btn secondary small"
                        disabled={busy !== null}
                        onClick={() => signBuiltIn(idx as 0 | 1 | 2)}
                      >
                        Sign {p.amountFormatted}
                      </button>
                    )
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Custom Browser-Local Agents */}
      <div className="stack" style={{ gap: 10, paddingTop: 4 }}>
        <div className="row-between">
          <div>
            <strong style={{ fontSize: 14 }}>Custom Agents (Browser-Local Testnet Wallets)</strong>
            <p className="fine" style={{ fontSize: 12 }}>
              Keys stay in your browser&apos;s localStorage. Copy an address to recharge tUSD8 (0 gas needed to sign &amp; settle) or tQDAY (to revoke on-chain).
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              value={newAgentName}
              onChange={(e) => setNewAgentName(e.target.value)}
              placeholder="Agent Delta (Oracle)"
              style={{ ...smallInputStyle, width: 175, textAlign: "left" }}
            />
            <button type="button" className="btn secondary small" onClick={handleCreateCustomAgent}>
              + Create Agent
            </button>
          </div>
        </div>

        {customAgents.length > 0 && (
          <div className="lines">
            {customAgents.map((ca) => {
              const bal = customBalances.data?.[ca.address.toLowerCase()];
              const p = staged?.participants.find((x) => x.kind === "custom" && x.address.toLowerCase() === ca.address.toLowerCase());
              const shareUnits = parseShareOrNull(ca.shareStr) ?? 0n;
              const balUnits = bal ? (parseShareOrNull(bal.balance) ?? 0n) : 0n;
              const lowFunds = ca.included && bal && balUnits < shareUnits;
              return (
                <div
                  key={ca.id}
                  className="line"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--bg)",
                    border: `1px dashed ${p?.revoked ? "var(--warn-line)" : p?.signed ? "var(--good-line)" : "var(--line-strong)"}`,
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={ca.included}
                        disabled={busy !== null}
                        title="Include this custom agent in the pool"
                        onChange={(e) => {
                          const next = customAgents.map((x) => (x.id === ca.id ? { ...x, included: e.target.checked } : x));
                          persistCustomAgents(next);
                          setDirtyConfig(true);
                        }}
                      />
                      <strong>{ca.name}</strong>
                      <span className="tag">{bal && bal.agentId !== "0" ? `Agent #${bal.agentId}` : "Local Wallet"}</span>
                      <button
                        type="button"
                        className="btn ghost small"
                        style={{ minHeight: 24, padding: "2px 8px", fontSize: 11 }}
                        onClick={() => copyAddress(ca.address)}
                      >
                        {copiedAddr === ca.address ? "✓ Copied" : `Copy ${short(ca.address)}`}
                      </button>
                      <button
                        type="button"
                        className="btn ghost small"
                        style={{ minHeight: 24, padding: "2px 7px", fontSize: 11 }}
                        onClick={() => handleRemoveCustomAgent(ca.id)}
                        title="Remove custom agent from this browser"
                      >
                        ✕
                      </button>
                    </span>
                    <span className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      <strong style={{ color: lowFunds ? "var(--warn)" : "var(--text)" }}>
                        {bal ? `${Number(bal.balance).toFixed(3)} tUSD8` : "Loading…"}
                      </strong>
                      {bal && ` · ${bal.gasBalance} tQDAY`}
                      {lowFunds && " · Fund tUSD8 to settle"}
                      {p?.sigPreview && ` · Sig ${p.sigPreview}`}
                    </span>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--text-muted)" }}>
                      <span>Share</span>
                      <input
                        aria-label={`${ca.name} share in tUSD8`}
                        value={ca.shareStr}
                        disabled={busy !== null}
                        onChange={(e) => {
                          const next = customAgents.map((x) => (x.id === ca.id ? { ...x, shareStr: e.target.value } : x));
                          persistCustomAgents(next);
                          if (ca.included) setDirtyConfig(true);
                        }}
                        style={smallInputStyle}
                      />
                    </label>

                    {!ca.included ? (
                      <span className="tag">Check box to include</span>
                    ) : !p || dirtyConfig ? (
                      <span className="tag">Apply Shares to stage</span>
                    ) : p.revoked ? (
                      <>
                        <span className="tag" style={{ background: "var(--warn-chip)", color: "var(--warn)", border: "1px solid var(--warn-line)" }}>
                          Revoked On-Chain
                        </span>
                        {p.revokeTxHash && (
                          <a href={txUrl(p.revokeTxHash)} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>Tx ↗</a>
                        )}
                      </>
                    ) : p.signed ? (
                      <>
                        <span className="tag" style={{ background: "var(--good-chip)", color: "var(--good)", border: "1px solid var(--good-line)" }}>
                          Signed Local
                        </span>
                        {!staged?.settled && (
                          <button
                            type="button"
                            className={`btn small ${bal?.canRevoke ? "warn" : "ghost"}`}
                            disabled={busy !== null || !bal?.canRevoke}
                            title={bal?.canRevoke ? "Broadcast revokePledge() from this custom agent" : "Send tQDAY to this agent to enable on-chain revoke"}
                            onClick={() => revokeCustomAgent(ca)}
                          >
                            {bal?.canRevoke ? "Revoke On-Chain" : "Needs tQDAY"}
                          </button>
                        )}
                      </>
                    ) : (
                      !staged?.settled && (
                        <button
                          type="button"
                          className="btn secondary small"
                          disabled={busy !== null}
                          onClick={() => signCustomAgent(ca)}
                        >
                          Sign {p.amountFormatted}
                        </button>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Merchant & Relayer Bar */}
      {d?.merchant && (
        <div className="lines" style={{ paddingTop: 4 }}>
          <div className="rule" />
          <div className="line">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span>Merchant Treasury</span>
              <button
                type="button"
                className="btn ghost small"
                style={{ minHeight: 24, padding: "2px 8px", fontSize: 11 }}
                onClick={() => copyAddress(d.merchant!)}
              >
                {copiedAddr === d.merchant ? "✓ Copied" : `Copy ${short(d.merchant)}`}
              </button>
            </span>
            <span className="mono"><strong>{Number(d.merchantBalance ?? 0).toFixed(3)} tUSD8</strong></span>
          </div>
          {d.relayer && (
            <div className="line muted" style={{ fontSize: 13 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <span>Relayer (Gas Payer)</span>
                <button
                  type="button"
                  className="btn ghost small"
                  style={{ minHeight: 24, padding: "2px 8px", fontSize: 11 }}
                  onClick={() => copyAddress(d.relayer!)}
                >
                  {copiedAddr === d.relayer ? "✓ Copied" : `Copy ${short(d.relayer)}`}
                </button>
              </span>
              <span className="mono">{d.relayerGas} tQDAY</span>
            </div>
          )}
        </div>
      )}

      {/* Controls */}
      {staged && !staged.settled && (
        <div className="stack" style={{ gap: 12 }}>
          <div className="row-between">
            <button
              type="button"
              className="btn secondary small"
              disabled={busy !== null || dirtyConfig || signedCount === totalParticipants}
              onClick={signAllParticipants}
            >
              {signedCount === totalParticipants ? `All ${totalParticipants} Participants Signed Off-Chain` : `Quick Action: Sign All ${totalParticipants} Off-Chain (0 Gas)`}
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
              <input type="checkbox" checked={tamper} disabled={busy !== null} onChange={(e) => setTamper(e.target.checked)} />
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
            <strong>Settled {result.targetTotal} tUSD8 ({result.participantCount} participants) in block {result.blockNumber} (1 tx · 0 agent gas)</strong>
            <a href={txUrl(result.txHash)} target="_blank" rel="noreferrer">View on Explorer ↗</a>
          </div>
          <span className="mono" style={{ fontSize: 12 }}>
            Pool: {short(result.poolId)} · Merchant: {result.balancesBefore?.merchant} → {result.balancesAfter?.merchant} tUSD8
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, paddingTop: 4 }}>
            <button type="button" className="btn small" disabled={checkingGate} onClick={() => verifyGate(result.poolId)}>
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
                ? "Blocked: On-Chain Revocation Triggered Atomic Rollback (0 tUSD8 Moved)"
                : result.scenario === "tamper"
                  ? "Blocked: Tampered Merchant Rejected On-Chain (0 tUSD8 Moved)"
                  : `Blocked: Incomplete Pool (${result.signedCount}/${result.totalCount} Signed · TargetMismatch)`}
            </strong>
            {result.revokeTxHash && <a href={txUrl(result.revokeTxHash)} target="_blank" rel="noreferrer">Revoke Tx ↗</a>}
          </div>
          <span style={{ fontSize: 13 }}>{result.revertReason}</span>
          <span className="mono" style={{ fontSize: 12 }}>
            Balances unchanged · Merchant stayed at {result.balancesAfter?.merchant} tUSD8
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, paddingTop: 4 }}>
            <button type="button" className="btn secondary small" disabled={checkingGate} onClick={() => verifyGate(result.poolId)}>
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
              Dataset: {gate.resource?.dataset} · Receipt: {gate.onChainReceipt.participantCount} participants · {(Number(gate.onChainReceipt.merchantAmount) / 1e6).toFixed(3)} tUSD8 to {short(gate.onChainReceipt.merchant)}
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
