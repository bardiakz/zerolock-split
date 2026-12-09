# ZeroLock Split — Zero-Custody Atomic `tUSD8` Group Pay & AI Agent Swarm Pooling

> **Built for QDay Aevum Builder Challenge #1 (Chain ID `44005`)**
> Based on [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, PQA Labs).

## Problem
When multiple AI agents or teammates pool `tUSD8` to pay for a shared API call, dataset, compute job, or group invoice, conventional smart contracts force every participant to lock funds on-chain upfront, hold native gas (`tQDAY`), and pay refund gas if a goal expires unmet.

## Solution
**ZeroLock Split** uses `tUSD8`'s native **EIP-3009 (`receiveWithAuthorization`)** so participants commit off-chain with **zero locked funds and zero gas**. Once pledges match `targetAmount`, a single relayer call to `settlePool()` pulls every share and pays the merchant atomically in one transaction. If a pool expires unmet, nothing touches the chain and zero refunds are required.

~~~text
[Agent Alpha] ──┐
[Agent Beta]  ──┼─► Off-chain EIP-3009 Signatures (0 gas, 0 locked tUSD8)
[Agent Gamma] ──┘        │
                         ▼
               [Next.js Relayer (/api/settle)]
                 • Simulates settlePool() first
                 • Submits legacy tx (type 0)
                         │
                         ▼
          [ZeroLockSplit.sol on QDay Aevum (44005)]
           1. Verifies deadline, targetAmount, agentsOnly registry
           2. Verifies zero revoked pledges (revokePledge kill-switch)
           3. Pulls all shares via tUSD8.receiveWithAuthorization()
           4. Transfers exact total atomically to Merchant
~~~

## Live Aevum Testnet Deployments & Verifiable Activity
- **Verified Contract (`ZeroLockSplit`):** [`0xf60CE58649D7eE4591e361661C904819043e885a`](
cat << 'EOF' >> README.md

## Security & Trust Controls
- **No Custody Before Settlement:** Tokens stay in payers' wallets until atomic execution.
- **Anti-Tamper Parameter Binding:** `poolId` commits to `(contract, chainId, merchant, targetAmount, deadline, salt, agentsOnly)` and every EIP-3009 nonce equals `keccak256(contract, poolId, payer)`. Modifying the merchant or amount invalidates every signature on-chain.
- **Instant User Sovereignty:** Any participant can call `revokePledge(poolId)` on-chain to void their commitment; settlement then reverts with `PledgeIsRevoked` and zero funds move from any participant.
- **Agent Identity Gate:** Pools with `agentsOnly = true` restrict settlement strictly to wallets registered via `registerAgent(metadataURI)`.
- **Aevum Platform Compatibility:** Compiled with `evm_version = "shanghai"` (verified via `tools/check-shanghai.mjs`), legacy (`type: 0`) transactions, RPC retry transport (`retryCount: 4`), and chunked 1,000-block event scanning (`getLogsChunked`).

## Quickstart & Testing
~~~bash
# 1. Install dependencies & submodules
make install

# 2. Build contracts, check Shanghai opcodes, run 18 unit tests + 4 live tUSD8 fork tests + typecheck
make check

# 3. Start the Next.js app (configure web/.env.local first)
pnpm --filter web dev
~~~

### Environment Variables (`web/.env.local`)
| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_NETWORKS` | `aevum` |
| `NEXT_PUBLIC_ZEROLOCK_AEVUM` | Deployed `ZeroLockSplit` address (`0xf60CE58649D7eE4591e361661C904819043e885a`) |
| `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM` | `5276865` (starting block for chunked Activity logs) |
| `RELAYER_PRIVATE_KEY` | Dedicated burner relayer key holding `tQDAY` for gasless settlement |
| `DEMO_MERCHANT_ADDRESS` | Recipient treasury for the 1-click "No Wallet Needed" live swarm demo |
| `DEMO_AGENT_1_KEY` / `_2_KEY` / `_3_KEY` | Three registered burner AI agent keys holding test `tUSD8` |
| `TRUSTED_IP_HEADER` | `x-vercel-forwarded-for` (for Vercel rate limiting) |

## Known Constraints & Mainnet Roadmap
- Relayer rate limits live in process memory for the prototype; production mainnet deployment moves them to Redis/Upstash.
- Mainnet roadmap: integrate QDay's Phase 2 native `pq_` post-quantum signature verification and official ERC-8004 reputation scoring once open on mainnet.

## License & Attribution
MIT License. Built on top of [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (© 2026 PQA Labs, MIT). Third-party licenses are listed in `NOTICE.md`.
