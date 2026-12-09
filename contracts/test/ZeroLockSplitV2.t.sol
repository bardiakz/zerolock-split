// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ZeroLockSplit} from "../src/ZeroLockSplit.sol";

contract MockUSD8V2 is ERC20 {
    bytes32 public constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    mapping(address => mapping(bytes32 => bool)) public authorizationState;

    constructor() ERC20("Test USD8", "tUSD8") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Test USD8"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
    }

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
    ) external {
        require(msg.sender == to, "caller must be payee");
        require(block.timestamp > validAfter && block.timestamp < validBefore, "auth window");
        require(!authorizationState[from][nonce], "auth used");
        bytes32 structHash = keccak256(abi.encode(RECEIVE_TYPEHASH, from, to, value, validAfter, validBefore, nonce));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
        require(ecrecover(digest, v, r, s) == from, "bad sig");
        authorizationState[from][nonce] = true;
        _transfer(from, to, value);
    }
}

contract ZeroLockSplitV2Test is Test {
    MockUSD8V2 internal token;
    ZeroLockSplit internal split;

    uint256 internal aliceKey = 0xA11CE;
    uint256 internal bobKey = 0xB0B;
    uint256 internal carolKey = 0xCA401;
    address internal alice;
    address internal bob;
    address internal carol;
    address internal merchant = address(0xBEEF);

    function setUp() public {
        vm.warp(1_700_000_000);
        token = new MockUSD8V2();
        split = new ZeroLockSplit(IERC20(address(token)));
        alice = vm.addr(aliceKey);
        bob = vm.addr(bobKey);
        carol = vm.addr(carolKey);
        token.mint(alice, 1_000_000);
        token.mint(bob, 1_000_000);
        token.mint(carol, 1_000_000);
    }

    function _sign(uint256 key, address payer, bytes32 id, uint256 amount, uint64 deadline)
        internal
        view
        returns (ZeroLockSplit.Pledge memory)
    {
        bytes32 nonce = split.authorizationNonce(id, payer);
        bytes32 structHash = keccak256(
            abi.encode(token.RECEIVE_TYPEHASH(), payer, address(split), amount, uint256(0), uint256(deadline), nonce)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return ZeroLockSplit.Pledge({
            payer: payer,
            amount: amount,
            validAfter: 0,
            validBefore: deadline,
            v: v,
            r: r,
            s: s
        });
    }

    function testFuzz_relayerFeeAndZeroContractBalance(uint96 rawTarget, uint16 rawFeeBps) public {
        uint256 target = bound(uint256(rawTarget), 3, 1_000_000_000_000);
        uint16 feeBps = uint16(bound(uint256(rawFeeBps), 0, 500));
        uint256 s0 = target / 3;
        uint256 s1 = target / 3;
        uint256 s2 = target - s0 - s1;

        token.mint(alice, s0);
        token.mint(bob, s1);
        token.mint(carol, s2);

        ZeroLockSplit.Pool memory pool = ZeroLockSplit.Pool({
            merchant: merchant,
            targetAmount: target,
            deadline: uint64(block.timestamp + 1 hours),
            salt: keccak256(abi.encode("fuzz", target, feeBps)),
            agentsOnly: false,
            feeBps: feeBps
        });
        bytes32 id = split.poolId(pool);
        ZeroLockSplit.Pledge[] memory pledges = new ZeroLockSplit.Pledge[](3);
        pledges[0] = _sign(aliceKey, alice, id, s0, pool.deadline);
        pledges[1] = _sign(bobKey, bob, id, s1, pool.deadline);
        pledges[2] = _sign(carolKey, carol, id, s2, pool.deadline);

        split.settlePool(pool, pledges);

        (address recM, uint64 settledAt, uint16 count, address relayer, uint128 mAmt, uint128 fAmt) = split.receiptOf(id);
        assertEq(recM, merchant);
        assertEq(settledAt, uint64(block.timestamp));
        assertEq(count, 3);
        assertEq(relayer, address(this));
        assertEq(uint256(mAmt) + uint256(fAmt), target);
        assertEq(token.balanceOf(address(split)), 0);
        assertTrue(split.isSettled(id));
    }

    function test_revertsWhenMerchantIsTokenOrSelf() public {
        address[2] memory bad = [address(token), address(split)];
        for (uint256 i = 0; i < 2; ++i) {
            ZeroLockSplit.Pool memory pool = ZeroLockSplit.Pool({
                merchant: bad[i],
                targetAmount: 10_000,
                deadline: uint64(block.timestamp + 1 hours),
                salt: keccak256(abi.encode("bad", i)),
                agentsOnly: false,
                feeBps: 0
            });
            ZeroLockSplit.Pledge[] memory pledges = new ZeroLockSplit.Pledge[](1);
            pledges[0] = _sign(aliceKey, alice, split.poolId(pool), 10_000, pool.deadline);
            vm.expectRevert(ZeroLockSplit.InvalidMerchant.selector);
            split.settlePool(pool, pledges);
        }
    }

    function test_revertsOnExcessiveFeeAndTooManyPledges() public {
        ZeroLockSplit.Pool memory feePool = ZeroLockSplit.Pool({
            merchant: merchant,
            targetAmount: 10_000,
            deadline: uint64(block.timestamp + 1 hours),
            salt: keccak256("fee"),
            agentsOnly: false,
            feeBps: 501
        });
        ZeroLockSplit.Pledge[] memory one = new ZeroLockSplit.Pledge[](1);
        one[0] = _sign(aliceKey, alice, split.poolId(feePool), 10_000, feePool.deadline);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.FeeTooHigh.selector, 501, 500));
        split.settlePool(feePool, one);

        ZeroLockSplit.Pool memory bigPool = ZeroLockSplit.Pool({
            merchant: merchant,
            targetAmount: 26_000,
            deadline: uint64(block.timestamp + 1 hours),
            salt: keccak256("big"),
            agentsOnly: false,
            feeBps: 0
        });
        ZeroLockSplit.Pledge[] memory many = new ZeroLockSplit.Pledge[](26);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.TooManyPledges.selector, 26, 25));
        split.settlePool(bigPool, many);
    }

    function test_revokeAfterSettleRevertsAndDuplicatePayerReverts() public {
        ZeroLockSplit.Pool memory dupPool = ZeroLockSplit.Pool({
            merchant: merchant,
            targetAmount: 20_000,
            deadline: uint64(block.timestamp + 1 hours),
            salt: keccak256("dup"),
            agentsOnly: false,
            feeBps: 0
        });
        bytes32 dupId = split.poolId(dupPool);
        ZeroLockSplit.Pledge[] memory dup = new ZeroLockSplit.Pledge[](2);
        dup[0] = _sign(aliceKey, alice, dupId, 10_000, dupPool.deadline);
        dup[1] = _sign(aliceKey, alice, dupId, 10_000, dupPool.deadline);
        vm.expectRevert("auth used");
        split.settlePool(dupPool, dup);

        ZeroLockSplit.Pool memory okPool = ZeroLockSplit.Pool({
            merchant: merchant,
            targetAmount: 10_000,
            deadline: uint64(block.timestamp + 1 hours),
            salt: keccak256("ok"),
            agentsOnly: false,
            feeBps: 0
        });
        bytes32 okId = split.poolId(okPool);
        ZeroLockSplit.Pledge[] memory one = new ZeroLockSplit.Pledge[](1);
        one[0] = _sign(aliceKey, alice, okId, 10_000, okPool.deadline);
        split.settlePool(okPool, one);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.PoolAlreadySettled.selector, okId));
        split.revokePledge(okId);
    }

    function test_deactivateAgentBlocksAgentsOnlyPool() public {
        vm.startPrank(alice);
        split.registerAgent("ipfs://agent-alice");
        split.deactivateAgent();
        vm.stopPrank();

        ZeroLockSplit.Pool memory pool = ZeroLockSplit.Pool({
            merchant: merchant,
            targetAmount: 10_000,
            deadline: uint64(block.timestamp + 1 hours),
            salt: keccak256("deact"),
            agentsOnly: true,
            feeBps: 0
        });
        ZeroLockSplit.Pledge[] memory one = new ZeroLockSplit.Pledge[](1);
        one[0] = _sign(aliceKey, alice, split.poolId(pool), 10_000, pool.deadline);
        vm.expectRevert(abi.encodeWithSelector(ZeroLockSplit.UnregisteredAgent.selector, alice));
        split.settlePool(pool, one);
    }
}
