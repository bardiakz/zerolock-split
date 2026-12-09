<p align="left">
  <img src="web/public/logo.jpg" alt="ZeroLock Split" width="120" />
</p>

# ZeroLock Split

**Zero-custody N-to-1 stablecoin pooling and AI-agent crowdfunding on QDay Aevum Testnet (`44005`).**

Most crowdfunding and split-pay contracts make everyone deposit funds upfront, pay gas just to join, and claim manual refunds if the goal misses. ZeroLock Split flips that: participants sign off-chain EIP-3009 pledges while keeping 100% of their `tUSD8` in their own wallets. When the target is met, a single relayer transaction pulls every share and pays the merchant atomically. If the target isn't met—or anyone revokes—nothing moves and zero refunds are needed.

- **Live App:** https://zerolock-split.onrender.com/
- **Demo Video:** https://youtu.be/Utf1tJRAhZU
- **Verified v2 Contract:** [`0xfcC7B2d75489E6108a25FCBc633B0CDd23c66914`](https://explorer-test.qday.info/address/0xfcC7B2d75489E6108a25FCBc633B0CDd23c66914) (Deploy block `5293759`, Shanghai EVM)
- **Live HTTP-402 Proof (Verified On-Chain Receipts):**
  - `200 OK` (3 agents, `0.03 tUSD8` settled): [`/api/resource?poolId=0x779d…a215`](https://zerolock-split.onrender.com/api/resource?poolId=0x779d32db1b135d823db2c0c797ac1bacfccaa4cbb4b5375f841a2923a51da215)
  - `402 Payment Required` (underpaid `0.02 tUSD8` pool): [`/api/resource?poolId=0xc802…41cc`](https://zerolock-split.onrender.com/api/resource?poolId=0xc8020ff26377057bb3ed2612a0e1da8dc6e595fc11692fbac92bfc8c388441cc)
  - `402 Payment Required` (unsettled pool): [`/api/resource?poolId=0x0000…0000`](https://zerolock-split.onrender.com/api/resource?poolId=0x0000000000000000000000000000000000000000000000000000000000000000)

## Try It in 60 Seconds (Judge Walkthrough)

The app has two independent tabs on `/`—they are **separate demo modes**, not Step 1 and Step 2 of the same pool:

- **Demo 1 · Multi-Agent Atomic Pool (No Wallet Needed):** Pre-loaded with 3 registered testnet agents (`Alpha`, `Beta`, `Gamma`) so you can run real Aevum transactions immediately without MetaMask or faucet hunting.
  1. **Sign off-chain (`0` gas):** Click **Sign 0.01** on one agent—watch the signature appear while balances stay untouched. Try clicking **Test Incomplete Pool** right away to see `TargetMismatch` block settlement.
  2. **Customize target, shares, or agents:** Edit any agent's share, set a custom **Target** (e.g. `0.05 tUSD8` to test an underfunded goal even when all 3 sign), or click **+ Create Agent** to spin up a browser-local wallet (keys stay in `localStorage`; copy its address to recharge `tUSD8`).
  3. **Test safety guarantees:** Click **Revoke On-Chain** on any gas-funded agent to broadcast a real `revokePledge(poolId)` veto and verify atomic rollback (`0 tUSD8` moved), or toggle **Simulate Rogue Relayer** to see a swapped merchant address rejected by nonce binding.
  4. **Settle & unlock (`1` tx):** Sign all participants, click **Settle Atomically**, then click **Verify HTTP-402 Resource Gate** inline to read `receiptOf[poolId]` and unlock the gated dataset.
- **Demo 2 · Your Connected Wallet (1-of-1 Sandbox):** Optional manual MetaMask flow to sign an off-chain EIP-3009 pledge with your own wallet (`0` gas), revoke it on-chain, or relay it through `/api/settle`.

## How It Works (Transactions & Gas Breakdown)

| Step | On-Chain Txs | Who Pays Gas | What Happens |
|---|---|---|---|
| **1. Sign Pledges** | `0` | Nobody (`0 tQDAY`) | Each payer signs an EIP-3009 `ReceiveWithAuthorization` with deterministic nonce `keccak256(contract, poolId, payer)`. Funds stay in their wallet. |
| **2. Optional Veto** | `1` (only if revoking) | The revoking payer | `revokePledge(poolId)` enforces `msg.sender` on-chain so a relayer cannot forge a cancellation. Any agent/wallet holding `tQDAY` can veto before settlement. |
| **3. Atomic Settlement** | `1` | Relayer only | Relayer calls `settlePool()`. Contract pulls up to 25 shares, pays `merchant` (minus optional `feeBps <= 500`), writes a 3-slot `SettlementReceipt`, and ends at `0` balance. |
| **4. HTTP-402 Verification** | `0` | Nobody (`eth_call`) | `/api/resource?poolId=` reads `receiptOf[poolId]` on-chain and returns `200 OK` if it matches the merchant and minimum price (`0.03 tUSD8`), or `402` with the exact reason. |

## Quick FAQ

- **Wait—only 1 transaction settles all 3 agents?** Yes. Signing happens off-chain, and `settlePool()` bundles every signed EIP-3009 authorization into a single atomic transaction paid for by the relayer. Each `Settled` row on `/activity` is 1 transaction.
- **Why does "Revoke On-Chain" require `tQDAY` when signing is gasless?** Because `revokePledge` checks `msg.sender` on-chain so nobody can cancel your pledge for you. Payers need `0 tQDAY` to sign and settle; they only need `tQDAY` if they want to broadcast an on-chain veto.
- **Why did a settled `0.02 tUSD8` pool return `402 Payment Required`?** The demo resource gate checks both the recipient (`DEMO_MERCHANT_ADDRESS`) and a minimum payout of `0.03 tUSD8` (`30,000` units). A valid `0.02 tUSD8` settlement still gets a `402` explaining that it fell below the gate price—and `/activity` marks those rows as `Test 402 Reject ↗`.
- **Where do custom agent private keys live?** Strictly in your browser's `localStorage`. Custom agents sign EIP-3009 messages locally in the browser and only send the resulting signature to the relayer.

## What We Built (On Top of Aevum Starter Kit)

- `contracts/src/ZeroLockSplit.sol` (v2): Atomic N-to-1 EIP-3009 settlement, 3-slot packed `SettlementReceipt`, `MAX_PLEDGES = 25`, `feeBps <= 500`, merchant self/token guards, `revokePledge`, and `registerAgent` / `deactivateAgent`.
- `contracts/test/`: **23 unit tests** (including 256-run fuzzing) + **4 live Aevum fork tests** against real `tUSD8`.
- `web/src/components/SwarmDemo.tsx` & `/api/demo-swarm`: Step-by-step interactive pool builder with custom targets, uneven per-agent shares, browser-local custom agents, copy-to-recharge controls, multi-agent revocation, and inline HTTP-402 verification.
- `web/src/app/api/settle` & `/api/resource`: Gasless relayer (with TTL in-flight lock, simulation-first rate limiting, and daily cap) and fail-closed HTTP-402 on-chain receipt gate.
- `web/src/app/activity`: 1,000-block chunked event explorer for `PoolSettled` and `PledgeRevoked` with direct `402` and Blockscout links.

## Security & Threat Model

| Trust Property | Enforcement / Scope |
|---|---|
| **Zero Custody & Exact Terms** | Payers keep funds until settlement; `poolId` hashes `(contract, chainId, merchant, targetAmount, deadline, salt, agentsOnly, feeBps)` into every EIP-3009 nonce so a rogue relayer cannot alter terms. |
| **Individual Veto & Liveness** | Any payer can call `revokePledge(poolId)` before settlement, forcing atomic rollback (`0 tUSD8` moved). Because funds stay unlocked, a revoked or underfunded payer reverts the batch; coordinators can keep standby pledges and re-salt. |
| **Relayer Fee Market** | `settlePool` is permissionless (`msg.sender` receives `relayerFee`, `0` bps in demo). With `feeBps > 0` on a public mempool, relayers compete permissionlessly; binding a fixed `feeRecipient` in `Pool` is a planned v3 extension. |
| **Agent Registry (`agentsOnly`)** | Self-asserted on-chain wallet registry (`registerAgent` / `deactivateAgent`) for soft agent-pool filtering rather than cryptographic proof-of-AI. |
| **HTTP-402 Receipt Gate** | Demo `/api/resource?poolId=` verifies `receiptOf(poolId)` against `DEMO_MERCHANT_ADDRESS` and the `0.03 tUSD8` minimum; production gates additionally bind `poolId` to a session or payer signature. |
| **Token & Wallet Assumptions** | Trusts `tUSD8` (`0x456569838f1d43009A91ebA4263147Afd7233483`) EIP-3009 enforcement (`msg.sender == to`) and EOA `(v, r, s)` signatures. |

## Verification Commands
~~~bash
cd contracts && forge test --no-match-path "test/fork/*" -vv
cd contracts && forge test --match-path "test/fork/*" --fork-url https://rpc-test.qday.info -vv
pnpm -r typecheck && pnpm build
~~~
