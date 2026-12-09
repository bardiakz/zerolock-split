import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

const REVERT_MESSAGES: Record<string, string> = {
  AlreadyPaid: "This order is already paid. Start a new order.",
  ZeroAmount: "The amount must be more than zero.",
  ZeroAddress: "Address cannot be the zero address.",
  InvalidMerchant: "Merchant cannot be the ZeroLockSplit or tUSD8 token contract.",
  AmountOverflow: "Target amount exceeds the maximum supported uint128 limit.",
  FeeTooHigh: "Relayer fee exceeds the 5.00% (500 bps) protocol cap.",
  PoolExpired: "This pool deadline has already passed. Create a new pool.",
  PoolAlreadySettled: "This pool is already settled on-chain.",
  EmptyPledges: "At least one signed pledge is required to settle.",
  TooManyPledges: "A single pool supports at most 25 pledges.",
  TargetMismatch: "Pledged shares do not sum to the exact pool target amount.",
  PledgeIsRevoked: "A participant revoked their pledge on-chain—atomic rollback triggered (0 tUSD8 moved).",
  UnregisteredAgent: "This pool requires registered agents (agentsOnly = true).",
  AgentAlreadyRegistered: "This wallet is already registered as an agent.",
};

/** Turns wallet / RPC / revert errors into one sentence a user can act on. */
export function explain(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  const dup = /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(fullMessage(error));
  if (dup) return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet. Nothing was sent.";
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name && REVERT_MESSAGES[name]) return REVERT_MESSAGES[name];
      const reason = revert.reason ?? "";
      if (/invalid signature|authorization is used/i.test(reason)) return "Signature mismatch or authorization already used. Sign a fresh pool.";
      if (/expired/i.test(reason)) return "Your signature expired before it was submitted. Nothing was charged. Sign again.";
      if (/exceeds balance|insufficient/i.test(reason)) return "Not enough tUSD8 in your wallet for this pool.";
      if (/allowance/i.test(reason)) return "The approval is lower than the order total. Approve again.";
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) return "Not enough tQDAY for gas. Get some from the faucet, or use Gasless mode.";
    return error.shortMessage;
  }
  return error.message;
}

function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as { message?: unknown; details?: unknown; cause?: unknown; data?: { cause?: unknown; message?: unknown } };
  return [e.message, e.details, e.data?.message, fullMessage(e.cause, depth + 1), fullMessage(e.data?.cause, depth + 1)]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
