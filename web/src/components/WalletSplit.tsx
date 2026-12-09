"use client";

import {
  authorizationWindow, checkoutTypedData, erc20Abi,
  TUSD8_DECIMALS, txUrl, zeroLockSplitAbi,
} from "@aevum-kit/aevum";
import { useEffect, useState } from "react";
import { formatUnits, isAddress, parseUnits, type Address, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract, useSignTypedData } from "wagmi";
import { readContract, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";
import { newOrderId, short } from "@/lib/order";

const inputStyle = {
  padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.22)",
  background: "rgba(255,255,255,0.04)", color: "inherit", fontFamily: "var(--font-jetbrains)",
} as const;

export function WalletSplit() {
  const { net } = useNetwork();
  const config = useConfig();
  const { address, isConnected, chainId, connector } = useAccount();
  const { signTypedDataAsync } = useSignTypedData();
  const onChain = isConnected && chainId === net.chain.id;
  const zeroLock = net.zeroLock;

  const [merchant, setMerchant] = useState("");
  const [amountStr, setAmountStr] = useState("0.02");
  const [salt, setSalt] = useState<Hex | null>(null);
  const [signed, setSigned] = useState<{ pool: { merchant: Address; targetAmount: string; deadline: string; salt: Hex; agentsOnly: boolean; feeBps: number }; poolId: Hex; validAfter: string; validBefore: string; signature: Hex } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [revokeHash, setRevokeHash] = useState<Hash | null>(null);

  useEffect(() => { setSalt(newOrderId()); }, []);
  useEffect(() => { if (address && !merchant) setMerchant(address); }, [address, merchant]);

  const tokenRead = useReadContract({
    address: zeroLock, abi: zeroLockSplitAbi, functionName: "token",
    chainId: net.chain.id, query: { enabled: Boolean(zeroLock) },
  });
  const tokenAddress = tokenRead.data;

  const bal = useReadContract({
    address: tokenAddress, abi: erc20Abi, functionName: "balanceOf",
    args: address ? [address] : undefined, chainId: net.chain.id,
    query: { enabled: onChain && Boolean(address && tokenAddress) },
  });

  function resetPool() {
    setSalt(newOrderId()); setSigned(null); setError(null); setTxHash(null); setRevokeHash(null);
  }

  async function onSign() {
    if (!address || !zeroLock || !salt || !tokenAddress) return;
    if (!isAddress(merchant)) { setError("Enter a valid 0x merchant address."); return; }
    setBusy("sign"); setError(null); setTxHash(null); setRevokeHash(null);
    try {
      const trimmed = amountStr.trim();
      if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) throw new Error("Enter a valid positive tUSD8 amount (up to 6 decimals).");
      const targetAmount = parseUnits(trimmed, TUSD8_DECIMALS);
      if (targetAmount <= 0n) throw new Error("Amount must be greater than 0.");
      const provider = (await connector?.getProvider()) as { request?: (a: { method: string }) => Promise<unknown> } | undefined;
      if (provider?.request) {
        const accs = (await provider.request({ method: "eth_requestAccounts" })) as string[] | undefined;
        if (accs && !accs.some((a) => a.toLowerCase() === address.toLowerCase())) {
          throw new Error("Reconnect your wallet: MetaMask is authorized for a different account.");
        }
      }
      const { validAfter, validBefore } = authorizationWindow(600);
      const pool = { merchant: merchant as Address, targetAmount, deadline: validBefore - 60n, salt, agentsOnly: false, feeBps: 0 };
      const id = await readContract(config, { address: zeroLock, abi: zeroLockSplitAbi, functionName: "poolId", args: [pool], chainId: net.chain.id });
      const nonce = await readContract(config, { address: zeroLock, abi: zeroLockSplitAbi, functionName: "authorizationNonce", args: [id, address], chainId: net.chain.id });
      const signature = await signTypedDataAsync({
        connector,
        ...checkoutTypedData(net.chain.id, tokenAddress, { from: address, to: zeroLock, value: targetAmount, validAfter, validBefore, nonce }),
      });
      setSigned({
        pool: { merchant: pool.merchant, targetAmount: targetAmount.toString(), deadline: pool.deadline.toString(), salt, agentsOnly: false, feeBps: 0 },
        poolId: id, validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature,
      });
    } catch (e) { setError(explain(e)); } finally { setBusy(null); }
  }

  async function onSettle() {
    if (!signed || !address) return;
    setBusy("settle"); setError(null);
    try {
      const res = await fetch("/api/settle", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId: net.chain.id, pool: signed.pool, pledges: [{ payer: address, amount: signed.pool.targetAmount, validAfter: signed.validAfter, validBefore: signed.validBefore, signature: signed.signature }] }),
      });
      const data = (await res.json()) as { hash?: Hash; error?: string };
      if (!res.ok || !data.hash) throw new Error(data.error ?? "Settlement rejected.");
      const receipt = await waitForTransactionReceipt(config, { hash: data.hash, chainId: net.chain.id });
      if (receipt.status !== "success") throw new Error("Settlement transaction reverted on-chain.");
      setTxHash(data.hash); bal.refetch();
    } catch (e) { setError(explain(e)); } finally { setBusy(null); }
  }

  async function onRevoke() {
    if (!signed || !address || !zeroLock) return;
    setBusy("revoke"); setError(null);
    try {
      const { request } = await simulateContract(config, { account: address, address: zeroLock, abi: zeroLockSplitAbi, functionName: "revokePledge", args: [signed.poolId], chainId: net.chain.id });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: net.chain.id });
      if (receipt.status !== "success") throw new Error("Revocation transaction reverted on-chain.");
      setRevokeHash(hash);
    } catch (e) { setError(explain(e)); } finally { setBusy(null); }
  }

  return (
    <section className="card stack" aria-label="Wallet Split Mode">
      <div className="row-between">
        <div><p className="eyebrow">Independent Sandbox · 1-of-1 Gasless Pledge (Optional)</p><h2>Sign, Revoke &amp; Settle With Your Own MetaMask</h2></div>
        <span className="mono">{bal.data !== undefined ? `${Number(formatUnits(bal.data, TUSD8_DECIMALS)).toFixed(2)} tUSD8` : "Connect wallet"}</span>
      </div>
      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "2fr 1fr" }}>
        <label className="stack" style={{ gap: 4 }}><span className="fine">Merchant Address</span><input value={merchant} onChange={(e) => setMerchant(e.target.value)} disabled={Boolean(signed)} placeholder="0x…" style={inputStyle} /></label>
        <label className="stack" style={{ gap: 4 }}><span className="fine">Amount (tUSD8)</span><input value={amountStr} onChange={(e) => setAmountStr(e.target.value)} disabled={Boolean(signed)} style={inputStyle} /></label>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {!signed ? (
          <button type="button" className="btn big" disabled={!onChain || !zeroLock || !tokenAddress || busy !== null} onClick={onSign}>
            {busy === "sign" ? "Check Wallet…" : `1. Sign Gasless Pledge (${amountStr} tUSD8)`}
          </button>
        ) : (
          <>
            <button type="button" className="btn big" disabled={busy !== null || Boolean(txHash)} onClick={onSettle}>{busy === "settle" ? "Relaying to Aevum…" : "2. Settle Atomically via Relayer"}</button>
            <button type="button" className="btn warn" disabled={busy !== null || Boolean(txHash) || Boolean(revokeHash)} onClick={onRevoke}>{busy === "revoke" ? "Revoking…" : "Revoke Pledge On-Chain"}</button>
            <button type="button" className="btn" disabled={busy !== null} onClick={resetPool}>New Pool</button>
          </>
        )}
      </div>
      {signed && !txHash && <div className="notice good"><strong>Off-chain pledge signed (0 gas spent, 0 tUSD8 locked)</strong><span className="mono" style={{ fontSize: 12 }}>Pool ID: {short(signed.poolId)} · Try clicking Revoke first, then Settle to verify on-chain protection.</span></div>}
      {revokeHash && <div className="notice warn"><div className="row-between"><strong>Pledge revoked on-chain — settlement will now revert</strong>{net.hasExplorer && <a href={txUrl(revokeHash)} target="_blank" rel="noreferrer">Explorer ↗</a>}</div></div>}
      {error && <div className="notice bad" role="alert"><strong>Rejected</strong><span>{error}</span></div>}
      {txHash && <div className="notice good" role="status"><div className="row-between"><strong>Settled {amountStr} tUSD8 gaslessly!</strong>{net.hasExplorer && <a href={txUrl(txHash)} target="_blank" rel="noreferrer">View on Explorer ↗</a>}</div></div>}
    </section>
  );
}
