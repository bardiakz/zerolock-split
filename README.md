# ZeroLock Split

**Zero-custody N-to-1 atomic crowdfunding & AI-agent payment pooling on QDay Aevum Testnet (`44005`).**

- **Live App:** https://zerolock-split.onrender.com/
- **Verified v2 Contract:** [`0xfcC7B2d75489E6108a25FCBc633B0CDd23c66914`](https://explorer-test.qday.info/address/0xfcC7B2d75489E6108a25FCBc633B0CDd23c66914) (Deploy block `5293759`)
- **HTTP-402 Receipt Gate:** `GET /api/resource?poolId=0x...`

## How It Works
Multiple participants or autonomous AI agents pool `tUSD8` (EIP-3009) without locking funds in escrow or holding `tQDAY` gas:
1. Each payer signs an off-chain EIP-3009 `ReceiveWithAuthorization` pledge whose deterministic nonce is `keccak256(contract, poolId, payer)`.
2. `poolId` hashes `(contract, chainId, merchant, targetAmount, deadline, salt, agentsOnly, feeBps)`—cryptographically locking payout terms.
3. Once pledges match `targetAmount`, a relayer calls `settlePool()` in one atomic transaction: `tUSD8` flows straight to `merchant` (minus optional `feeBps <= 500` to `msg.sender`), a 3-slot `SettlementReceipt` is stored in `receiptOf[poolId]`, and the contract ends at `0` balance.

## What We Built (On Top of Aevum Starter Kit)
- `contracts/src/ZeroLockSplit.sol` (v2): Atomic N-to-1 EIP-3009 settlement, 3-slot packed `SettlementReceipt`, `MAX_PLEDGES = 25`, `feeBps <= 500`, merchant self/token guards, `revokePledge`, and `registerAgent` / `deactivateAgent`.
- `contracts/test/ZeroLockSplit.t.sol`, `ZeroLockSplitV2.t.sol`, `fork/ZeroLockFork.t.sol`: **23 unit tests** (including 256-run fuzzing) + **4 live Aevum fork tests** against real `tUSD8`.
- `web/src/app/api/demo-swarm`, `/api/settle`, `/api/resource`: Live 3-agent swarm demo, gasless relayer with concurrency lock, and HTTP-402 on-chain receipt verification endpoint.
- `web/src/app/activity`: 1,000-block chunked event explorer for `PoolSettled` and `PledgeRevoked`.

## Security & Threat Model

| Trust Property | Enforcement / Scope |
|---|---|
| **Zero Custody & Exact Terms** | Payers keep funds until settlement; `poolId` binds `merchant`, `targetAmount`, `deadline`, `salt`, `agentsOnly`, and `feeBps` into every EIP-3009 nonce. |
| **Individual Veto & Liveness** | Any payer can call `revokePledge(poolId)` prior to settlement, causing atomic rollback (`0 tUSD8` moved). Because funds are unlocked, a revoked/underfunded pledge reverts the batch; coordinators can hold standby pledges and re-salt. |
| **Relayer Fee Market** | `settlePool` is permissionless (`msg.sender` receives `relayerFee`, `0` bps in demo). On public mempools with `feeBps > 0`, relayers compete permissionlessly; binding a dedicated `feeRecipient` in `Pool` is a planned v3 extension. |
| **Agent Registry (`agentsOnly`)** | Self-asserted on-chain wallet registry (`registerAgent` / `deactivateAgent`) for soft agent-pool filtering rather than cryptographic proof-of-AI. |
| **HTTP-402 Receipt Gate** | Demo `/api/resource?poolId=` verifies `receiptOf(poolId)` against `DEMO_MERCHANT_ADDRESS` and minimum price; production gates additionally bind `poolId` to a session or payer signature to prevent receipt sharing. |
| **Token & Wallet Assumptions** | Trusts `tUSD8` (`0x456569838f1d43009A91ebA4263147Afd7233483`) EIP-3009 enforcement (`msg.sender == to`) and EOA `(v, r, s)` signatures. |

## Verification Commands
```bash
cd contracts && forge test --no-match-path "test/fork/*" -vv
cd contracts && forge test --match-path "test/fork/*" --fork-url [https://rpc-test.qday.info](https://rpc-test.qday.info) -vv
pnpm -r typecheck && pnpm build
