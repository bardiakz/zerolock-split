// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {ZeroLockSplit} from "../src/ZeroLockSplit.sol";

contract ZeroLockSplitTest is Test {
    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    MockUSD8 private token;
    ZeroLockSplit private split;

    uint256 private constant AGENT1_PK = 0xA11CE;
    uint256 private constant AGENT2_PK = 0xB0B;
    uint256 private constant AGENT3_PK = 0xCA101;

    address private agent1;
    address private agent2;
    address private agent3;
    address private merchant = makeAddr("merchant");
    address private relayer = makeAddr("relayer");
    address private attacker = makeAddr("attacker");

    function setUp() public {
        token = new MockUSD8();
        split = new ZeroLockSplit(IERC20(address(token)));

        agent1 = vm.addr(AGENT1_PK);
        agent2 = vm.addr(AGENT2_PK);
        agent3 = vm.addr(AGENT3_PK);

        token.mint(agent1, 100e6);
        token.mint(agent2, 100e6);
        token.mint(agent3, 100e6);
    }

    function _defaultPool(bool agentsOnly) internal view returns (ZeroLockSplit.Pool memory) {
        return ZeroLockSplit.Pool({
            merchant: merchant,
            targetAmount: 30e6,
            deadline: uint64(block.timestamp + 1 hours),
            salt: keccak256("dataset-purchase-001"),
            agentsOnly: agentsOnly,
            feeBps: 0
        });
    }

    function _signPledge(
        uint256 pk,
        address payer,
        bytes32 id,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore
    ) internal view returns (ZeroLockSplit.Pledge memory) {
        bytes32 domainSeparator = keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, keccak256("tUSD8"), keccak256("2"), block.chainid, address(token))
        );
        bytes32 nonce = split.authorizationNonce(id, payer);
        bytes32 structHash = keccak256(
            abi.encode(
                RECEIVE_WITH_AUTHORIZATION_TYPEHASH,
                payer,
                address(split),
                amount,
                validAfter,
                validBefore,
                nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);

        return ZeroLockSplit.Pledge({
            payer: payer,
            amount: amount,
            validAfter: validAfter,
            validBefore: validBefore,
            v: v,
            r: r,
            s: s
        });
    }

    function _threePledges(ZeroLockSplit.Pool memory pool) internal view returns (ZeroLockSplit.Pledge[] memory) {
        bytes32 id = split.poolId(pool);
        uint256 validBefore = uint256(pool.deadline) + 1;
        ZeroLockSplit.Pledge[] memory pledges = new ZeroLockSplit.Pledge[](3);
        pledges[0] = _signPledge(AGENT1_PK, agent1, id, 10e6, 0, validBefore);
        pledges[1] = _signPledge(AGENT2_PK, agent2, id, 10e6, 0, validBefore);
        pledges[2] = _signPledge(AGENT3_PK, agent3, id, 10e6, 0, validBefore);
        return pledges;
    }

    function test_settlePool_threePayersAtomic() public {
        ZeroLockSplit.Pool memory pool = _defaultPool(false);
        ZeroLockSplit.Pledge[] memory pledges = _threePledges(pool);

        // Zero custody before settlement: all balances stay intact
        assertEq(token.balanceOf(agent1), 100e6);
        assertEq(token.balanceOf(merchant), 0);

        vm.prank(relayer);
        split.settlePool(pool, pledges);

        assertTrue(split.isSettled(split.poolId(pool)));
        assertEq(token.balanceOf(agent1), 90e6);
        assertEq(token.balanceOf(agent2), 90e6);
        assertEq(token.balanceOf(agent3), 90e6);
        assertEq(token.balanceOf(merchant), 30e6);
        assertEq(token.balanceOf(address(split)), 0);
    }

    function test_settlePool_revertsOnRevokedPledge_zeroFundsMove() public {
        ZeroLockSplit.Pool memory pool = _defaultPool(false);
        bytes32 id = split.poolId(pool);
        ZeroLockSplit.Pledge[] memory pledges = _threePledges(pool);

        vm.prank(agent2);
        split.revokePledge(id);
        assertTrue(split.isRevoked(id, agent2));

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.PledgeIsRevoked.selector, id, agent2));
        split.settlePool(pool, pledges);

        // Atomic rollback: nobody lost a single unit
        assertEq(token.balanceOf(agent1), 100e6);
        assertEq(token.balanceOf(agent2), 100e6);
        assertEq(token.balanceOf(agent3), 100e6);
        assertEq(token.balanceOf(merchant), 0);
    }

    function test_settlePool_revertsOnTamperedMerchant() public {
        ZeroLockSplit.Pool memory pool = _defaultPool(false);
        ZeroLockSplit.Pledge[] memory pledges = _threePledges(pool);

        // Relayer attempts to redirect payout to attacker
        pool.merchant = attacker;

        vm.prank(relayer);
        vm.expectRevert();
        split.settlePool(pool, pledges);
    }

    function test_settlePool_revertsOnExpiredDeadline() public {
        ZeroLockSplit.Pool memory pool = _defaultPool(false);
        bytes32 id = split.poolId(pool);
        ZeroLockSplit.Pledge[] memory pledges = _threePledges(pool);

        vm.warp(uint256(pool.deadline) + 1);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.PoolExpired.selector, id, pool.deadline));
        split.settlePool(pool, pledges);
    }

    function test_settlePool_revertsOnTargetMismatch() public {
        ZeroLockSplit.Pool memory pool = _defaultPool(false);
        bytes32 id = split.poolId(pool);
        uint256 validBefore = uint256(pool.deadline) + 1;

        ZeroLockSplit.Pledge[] memory shortPledges = new ZeroLockSplit.Pledge[](2);
        shortPledges[0] = _signPledge(AGENT1_PK, agent1, id, 10e6, 0, validBefore);
        shortPledges[1] = _signPledge(AGENT2_PK, agent2, id, 10e6, 0, validBefore);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.TargetMismatch.selector, 30e6, 20e6));
        split.settlePool(pool, shortPledges);
    }

    function test_settlePool_agentsOnlyGate() public {
        ZeroLockSplit.Pool memory pool = _defaultPool(true);
        ZeroLockSplit.Pledge[] memory pledges = _threePledges(pool);

        // Fails before agents register
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.UnregisteredAgent.selector, agent1));
        split.settlePool(pool, pledges);

        // Register all 3 agents
        vm.prank(agent1);
        split.registerAgent("ipfs://agent-alpha");
        vm.prank(agent2);
        split.registerAgent("ipfs://agent-beta");
        vm.prank(agent3);
        split.registerAgent("ipfs://agent-gamma");

        vm.prank(relayer);
        split.settlePool(pool, pledges);

        assertTrue(split.isSettled(split.poolId(pool)));
        assertEq(token.balanceOf(merchant), 30e6);
    }

    function test_settlePool_cannotReplay() public {
        ZeroLockSplit.Pool memory pool = _defaultPool(false);
        bytes32 id = split.poolId(pool);
        ZeroLockSplit.Pledge[] memory pledges = _threePledges(pool);

        vm.prank(relayer);
        split.settlePool(pool, pledges);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.PoolAlreadySettled.selector, id));
        split.settlePool(pool, pledges);
    }
}
