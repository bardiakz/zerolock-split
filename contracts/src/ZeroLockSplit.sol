// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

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

contract ZeroLockSplit is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant MAX_FEE_BPS = 500; // 5.00% hard cap
    uint256 public constant MAX_PLEDGES = 25;

    struct Pool {
        address merchant;
        uint256 targetAmount;
        uint64 deadline;
        bytes32 salt;
        bool agentsOnly;
        uint16 feeBps;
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

    // Packed into 3 storage slots (20+8+2 = 30B, 20B, 16+16 = 32B)
    struct SettlementReceipt {
        address merchant;
        uint64 settledAt;
        uint16 participantCount;
        address relayer;
        uint128 merchantAmount;
        uint128 relayerFee;
    }

    IERC20 public immutable token;
    uint256 public nextAgentId = 1;

    mapping(bytes32 => SettlementReceipt) public receiptOf;
    mapping(bytes32 => mapping(address => bool)) public isRevoked;
    mapping(address => uint256) public agentIdOf;
    mapping(uint256 => string) public agentMetadataURI;

    event PoolSettled(
        bytes32 indexed poolId,
        address indexed merchant,
        address indexed relayer,
        uint256 merchantAmount,
        uint256 relayerFee,
        uint256 participantCount
    );
    event PledgePulled(bytes32 indexed poolId, address indexed payer, uint256 amount);
    event PledgeRevoked(bytes32 indexed poolId, address indexed payer);
    event AgentRegistered(uint256 indexed agentId, address indexed wallet, string metadataURI);
    event AgentDeactivated(uint256 indexed agentId, address indexed wallet);

    error ZeroAddress();
    error InvalidMerchant();
    error ZeroAmount();
    error AmountOverflow();
    error FeeTooHigh(uint16 feeBps, uint16 maxFeeBps);
    error PoolExpired(bytes32 poolId, uint64 deadline);
    error PoolAlreadySettled(bytes32 poolId);
    error EmptyPledges();
    error TooManyPledges(uint256 count, uint256 maxPledges);
    error TargetMismatch(uint256 target, uint256 actual);
    error PledgeIsRevoked(bytes32 poolId, address payer);
    error UnregisteredAgent(address payer);
    error AgentAlreadyRegistered(address wallet, uint256 agentId);

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    function isSettled(bytes32 id) public view returns (bool) {
        return receiptOf[id].merchant != address(0);
    }

    function poolId(Pool calldata pool) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                address(this),
                block.chainid,
                pool.merchant,
                pool.targetAmount,
                pool.deadline,
                pool.salt,
                pool.agentsOnly,
                pool.feeBps
            )
        );
    }

    function authorizationNonce(bytes32 id, address payer) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), id, payer));
    }

    function isPledgeRevoked(bytes32 id, address payer) external view returns (bool) {
        return isRevoked[id][payer];
    }

    function registerAgent(string calldata metadataURI) external returns (uint256 id) {
        if (agentIdOf[msg.sender] != 0) revert AgentAlreadyRegistered(msg.sender, agentIdOf[msg.sender]);
        id = nextAgentId++;
        agentIdOf[msg.sender] = id;
        agentMetadataURI[id] = metadataURI;
        emit AgentRegistered(id, msg.sender, metadataURI);
    }

    function deactivateAgent() external {
        uint256 id = agentIdOf[msg.sender];
        if (id == 0) revert UnregisteredAgent(msg.sender);
        delete agentIdOf[msg.sender];
        emit AgentDeactivated(id, msg.sender);
    }

    function revokePledge(bytes32 id) external {
        if (isSettled(id)) revert PoolAlreadySettled(id);
        isRevoked[id][msg.sender] = true;
        emit PledgeRevoked(id, msg.sender);
    }

    function settlePool(Pool calldata pool, Pledge[] calldata pledges) external nonReentrant {
        if (pool.merchant == address(0)) revert ZeroAddress();
        if (pool.merchant == address(this) || pool.merchant == address(token)) revert InvalidMerchant();
        if (pool.targetAmount == 0) revert ZeroAmount();
        if (pool.targetAmount > type(uint128).max) revert AmountOverflow();
        if (pool.feeBps > MAX_FEE_BPS) revert FeeTooHigh(pool.feeBps, MAX_FEE_BPS);
        uint256 len = pledges.length;
        if (len == 0) revert EmptyPledges();
        if (len > MAX_PLEDGES) revert TooManyPledges(len, MAX_PLEDGES);

        bytes32 id = poolId(pool);
        if (block.timestamp >= pool.deadline) revert PoolExpired(id, pool.deadline);
        if (isSettled(id)) revert PoolAlreadySettled(id);

        uint256 total;
        for (uint256 i = 0; i < len;) {
            Pledge calldata p = pledges[i];
            if (p.payer == address(0)) revert ZeroAddress();
            if (p.amount == 0) revert ZeroAmount();
            if (isRevoked[id][p.payer]) revert PledgeIsRevoked(id, p.payer);
            if (pool.agentsOnly && agentIdOf[p.payer] == 0) revert UnregisteredAgent(p.payer);
            total += p.amount;
            unchecked { ++i; }
        }
        if (total != pool.targetAmount) revert TargetMismatch(pool.targetAmount, total);

        uint256 relayerFee = (pool.targetAmount * pool.feeBps) / 10_000;
        uint256 merchantAmount = pool.targetAmount - relayerFee;

        receiptOf[id] = SettlementReceipt({
            merchant: pool.merchant,
            settledAt: uint64(block.timestamp),
            participantCount: uint16(len),
            relayer: msg.sender,
            merchantAmount: uint128(merchantAmount),
            relayerFee: uint128(relayerFee)
        });

        for (uint256 i = 0; i < len;) {
            Pledge calldata p = pledges[i];
            bytes32 nonce = authorizationNonce(id, p.payer);
            IERC3009(address(token)).receiveWithAuthorization(
                p.payer,
                address(this),
                p.amount,
                p.validAfter,
                p.validBefore,
                nonce,
                p.v,
                p.r,
                p.s
            );
            emit PledgePulled(id, p.payer, p.amount);
            unchecked { ++i; }
        }

        token.safeTransfer(pool.merchant, merchantAmount);
        if (relayerFee > 0) {
            token.safeTransfer(msg.sender, relayerFee);
        }
        emit PoolSettled(id, pool.merchant, msg.sender, merchantAmount, relayerFee, len);
    }
}
