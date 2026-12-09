import { parseAbi, type Address } from "viem";

/** tUSD8 on Aevum testnet: a USDC-style token (FiatTokenV2) with 6 decimals, EIP-2612 and EIP-3009. */
export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
export const TUSD8_DECIMALS = 6;

/** EIP-712 domain of tUSD8. MockUSD8 (local) uses the same name and version. */
export function tusd8Domain(chainId: number, verifyingContract: Address) {
  return { name: "tUSD8", version: "2", chainId, verifyingContract } as const;
}

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export const eip3009Abi = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

/** ABI of contracts/src/Checkout.sol. */
export const checkoutAbi = parseAbi([
  "function token() view returns (address)",
  "function merchant() view returns (address)",
  "function pay(bytes32 orderId, uint256 amount)",
  "function payWithAuthorization(bytes32 orderId, address from, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function authorizationNonce(bytes32 orderId) view returns (bytes32)",
  "function isPaid(bytes32 orderId) view returns (bool)",
  "function paymentOf(bytes32 orderId) view returns ((address payer, uint64 paidAt, uint256 amount))",
  "event Paid(bytes32 indexed orderId, address indexed payer, uint256 amount)",
  "error AlreadyPaid(bytes32 orderId)",
  "error ZeroAmount()",
  "error ZeroAddress()",
]);

/** Deployed ZeroLockSplit v2 on QDay Aevum Testnet (Chain ID 44005). */
export const ZEROLOCK_AEVUM_ADDRESS: Address = "0xfcC7B2d75489E6108a25FCBc633B0CDd23c66914";
export const ZEROLOCK_AEVUM_DEPLOY_BLOCK = 5293759n;

/** ABI of contracts/src/ZeroLockSplit.sol (v2). */
export const zeroLockSplitAbi = parseAbi([
  "function token() view returns (address)",
  "function MAX_FEE_BPS() view returns (uint16)",
  "function MAX_PLEDGES() view returns (uint256)",
  "function nextAgentId() view returns (uint256)",
  "function receiptOf(bytes32 id) view returns (address merchant, uint64 settledAt, uint16 participantCount, address relayer, uint128 merchantAmount, uint128 relayerFee)",
  "function isRevoked(bytes32 id, address payer) view returns (bool)",
  "function agentIdOf(address wallet) view returns (uint256)",
  "function agentMetadataURI(uint256 agentId) view returns (string)",
  "function isSettled(bytes32 id) view returns (bool)",
  "function poolId((address merchant, uint256 targetAmount, uint64 deadline, bytes32 salt, bool agentsOnly, uint16 feeBps) pool) view returns (bytes32)",
  "function authorizationNonce(bytes32 id, address payer) view returns (bytes32)",
  "function registerAgent(string metadataURI) returns (uint256 id)",
  "function deactivateAgent()",
  "function revokePledge(bytes32 id)",
  "function settlePool((address merchant, uint256 targetAmount, uint64 deadline, bytes32 salt, bool agentsOnly, uint16 feeBps) pool, (address payer, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)[] pledges)",
  "event PoolSettled(bytes32 indexed poolId, address indexed merchant, address indexed relayer, uint256 merchantAmount, uint256 relayerFee, uint256 participantCount)",
  "event PledgePulled(bytes32 indexed poolId, address indexed payer, uint256 amount)",
  "event PledgeRevoked(bytes32 indexed poolId, address indexed payer)",
  "event AgentRegistered(uint256 indexed agentId, address indexed wallet, string metadataURI)",
  "event AgentDeactivated(uint256 indexed agentId, address indexed wallet)",
  "error ZeroAddress()",
  "error InvalidMerchant()",
  "error ZeroAmount()",
  "error AmountOverflow()",
  "error FeeTooHigh(uint16 feeBps, uint16 maxFeeBps)",
  "error PoolExpired(bytes32 poolId, uint64 deadline)",
  "error PoolAlreadySettled(bytes32 poolId)",
  "error EmptyPledges()",
  "error TooManyPledges(uint256 count, uint256 maxPledges)",
  "error TargetMismatch(uint256 target, uint256 actual)",
  "error PledgeIsRevoked(bytes32 poolId, address payer)",
  "error UnregisteredAgent(address payer)",
  "error AgentAlreadyRegistered(address wallet, uint256 agentId)",
]);
