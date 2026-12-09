// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice EIP-3009 signed transfer interface implemented by tUSD8 on Aevum.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title ZeroLockSplit
/// @notice Zero-custody atomic N-to-1 tUSD8 group payment and AI agent swarm pooling protocol.
///         Participants sign off-chain EIP-3009 authorizations without locking funds or paying gas.
///         Once commitments match `targetAmount`, a relayer settles every share in one atomic tx.
contract ZeroLockSplit {
    using SafeERC20 for IERC20;

    struct Pool {
        address merchant;
        uint256 targetAmount;
        uint64 deadline;
        bytes32 salt;
        bool agentsOnly;
    }

    struct Pledge {
        address payer;
        uint256 amount;
        uint256 validAfter;
        uint256 validBefore;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    struct Settlement {
        address merchant;
        uint256 totalAmount;
        uint256 settledAt;
        uint256 participantCount;
        bool settled;
    }

    IERC20 public immutable token;
    uint256 public constant MAX_PLEDGES = 20;

    uint256 public nextAgentId = 1;
    uint256 private _locked = 1;

    mapping(bytes32 poolId => Settlement) private _settlements;
    mapping(bytes32 poolId => mapping(address payer => bool)) private _revoked;
    mapping(address wallet => uint256 agentId) public agentIdOf;
    mapping(uint256 agentId => string metadataURI) public agentURI;

    event AgentRegistered(uint256 indexed agentId, address indexed wallet, string metadataURI);
    event PledgeRevoked(bytes32 indexed poolId, address indexed payer);
    event PledgePulled(bytes32 indexed poolId, address indexed payer, uint256 amount);
    event PoolSettled(
        bytes32 indexed poolId,
        address indexed merchant,
        uint256 totalAmount,
        uint256 participantCount
    );

    error ZeroAddress();
    error ZeroAmount();
    error ReentrantCall();
    error InvalidPledgeCount(uint256 count);
    error PoolAlreadySettled(bytes32 poolId);
    error PoolExpired(bytes32 poolId, uint64 deadline);
    error PledgeIsRevoked(bytes32 poolId, address payer);
    error UnregisteredAgent(address payer);
    error TargetMismatch(uint256 expected, uint256 actual);

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrantCall();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice Register or update caller's on-chain AI agent identity metadata URI.
    function registerAgent(string calldata metadataURI) external returns (uint256 agentId) {
        agentId = agentIdOf[msg.sender];
        if (agentId == 0) {
            agentId = nextAgentId++;
            agentIdOf[msg.sender] = agentId;
        }
        agentURI[agentId] = metadataURI;
        emit AgentRegistered(agentId, msg.sender, metadataURI);
    }

    /// @notice Permanently revoke caller's off-chain pledge for `id` before settlement.
    function revokePledge(bytes32 id) external {
        if (_settlements[id].settled) revert PoolAlreadySettled(id);
        _revoked[id][msg.sender] = true;
        emit PledgeRevoked(id, msg.sender);
    }

    /// @notice Atomically pull all signed EIP-3009 pledges and settle `pool.targetAmount` to `pool.merchant`.
    function settlePool(Pool calldata pool, Pledge[] calldata pledges) external nonReentrant {
        if (pool.merchant == address(0)) revert ZeroAddress();
        if (pool.targetAmount == 0) revert ZeroAmount();
        uint256 count = pledges.length;
        if (count == 0 || count > MAX_PLEDGES) revert InvalidPledgeCount(count);

        bytes32 id = poolId(pool);
        if (_settlements[id].settled) revert PoolAlreadySettled(id);
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > pool.deadline) revert PoolExpired(id, pool.deadline);

        uint256 total = 0;
        for (uint256 i = 0; i < count; ++i) {
            Pledge calldata p = pledges[i];
            if (p.payer == address(0)) revert ZeroAddress();
            if (p.amount == 0) revert ZeroAmount();
            if (_revoked[id][p.payer]) revert PledgeIsRevoked(id, p.payer);
            if (pool.agentsOnly && agentIdOf[p.payer] == 0) revert UnregisteredAgent(p.payer);
            total += p.amount;
        }
        if (total != pool.targetAmount) revert TargetMismatch(pool.targetAmount, total);

        // Effects before external interactions
        _settlements[id] = Settlement({
            merchant: pool.merchant,
            totalAmount: total,
            settledAt: block.timestamp,
            participantCount: count,
            settled: true
        });
        emit PoolSettled(id, pool.merchant, total, count);

        // Interactions: pull each participant's share via EIP-3009, then pay merchant
        for (uint256 i = 0; i < count; ++i) {
            Pledge calldata p = pledges[i];
            IERC3009(address(token)).receiveWithAuthorization(
                p.payer,
                address(this),
                p.amount,
                p.validAfter,
                p.validBefore,
                authorizationNonce(id, p.payer),
                p.v,
                p.r,
                p.s
            );
            emit PledgePulled(id, p.payer, p.amount);
        }

        token.safeTransfer(pool.merchant, total);
    }

    /// @notice Deterministic pool ID committing to every pool parameter and chain ID.
    function poolId(Pool calldata pool) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                address(this),
                block.chainid,
                pool.merchant,
                pool.targetAmount,
                pool.deadline,
                pool.salt,
                pool.agentsOnly
            )
        );
    }

    /// @notice Deterministic EIP-3009 nonce binding a payer's signature to one pool and this contract.
    function authorizationNonce(bytes32 id, address payer) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), id, payer));
    }

    function settlementOf(bytes32 id) external view returns (Settlement memory) {
        return _settlements[id];
    }

    function isSettled(bytes32 id) external view returns (bool) {
        return _settlements[id].settled;
    }

    function isRevoked(bytes32 id, address payer) external view returns (bool) {
        return _revoked[id][payer];
    }
}
