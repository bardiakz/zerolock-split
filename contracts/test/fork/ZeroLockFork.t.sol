// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ZeroLockSplit} from "../../src/ZeroLockSplit.sol";

interface IMintableTUSD8 is IERC20 {
    function configureMinter(address minter, uint256 minterAllowedAmount) external returns (bool);
    function mint(address to, uint256 amount) external returns (bool);
}

contract ZeroLockForkTest is Test {
    address private constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address private constant TUSD8_MASTER_MINTER = 0x4d4b7031D35B74215bebe33F6AF6e682Ea99d0b1;

    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    ZeroLockSplit private split;

    uint256 private constant PK1 = 0x1111;
    uint256 private constant PK2 = 0x2222;
    uint256 private constant PK3 = 0x3333;

    address private p1;
    address private p2;
    address private p3;
    address private merchant = makeAddr("fork-merchant");
    address private relayer = makeAddr("fork-relayer");

    function setUp() public {
        split = new ZeroLockSplit(IERC20(TUSD8));
        p1 = vm.addr(PK1);
        p2 = vm.addr(PK2);
        p3 = vm.addr(PK3);

        vm.deal(TUSD8_MASTER_MINTER, 1 ether);
        vm.startPrank(TUSD8_MASTER_MINTER);
        IMintableTUSD8(TUSD8).configureMinter(TUSD8_MASTER_MINTER, 1_000_000e6);
        IMintableTUSD8(TUSD8).mint(p1, 10e6);
        IMintableTUSD8(TUSD8).mint(p2, 10e6);
        IMintableTUSD8(TUSD8).mint(p3, 10e6);
        vm.stopPrank();
    }

    function _sign(uint256 pk, address payer, bytes32 id, uint256 amount, uint256 validBefore)
        internal
        view
        returns (ZeroLockSplit.Pledge memory)
    {
        bytes32 domainSeparator = keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, keccak256("tUSD8"), keccak256("2"), block.chainid, TUSD8)
        );
        bytes32 structHash = keccak256(
            abi.encode(
                RECEIVE_WITH_AUTHORIZATION_TYPEHASH,
                payer,
                address(split),
                amount,
                0,
                validBefore,
                split.authorizationNonce(id, payer)
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);

        return ZeroLockSplit.Pledge({
            payer: payer,
            amount: amount,
            validAfter: 0,
            validBefore: validBefore,
            v: v,
            r: r,
            s: s
        });
    }

    function test_realTusd8_atomicThreePartySplit() public {
        ZeroLockSplit.Pool memory pool = ZeroLockSplit.Pool({
            merchant: merchant,
            targetAmount: 3e6,
            deadline: uint64(block.timestamp + 1 hours),
            salt: keccak256("aevum-fork-pool-1"),
            agentsOnly: false, feeBps: 0 });
        bytes32 id = split.poolId(pool);
        uint256 validBefore = uint256(pool.deadline) + 1;

        ZeroLockSplit.Pledge[] memory pledges = new ZeroLockSplit.Pledge[](3);
        pledges[0] = _sign(PK1, p1, id, 1e6, validBefore);
        pledges[1] = _sign(PK2, p2, id, 1e6, validBefore);
        pledges[2] = _sign(PK3, p3, id, 1e6, validBefore);

        vm.prank(relayer);
        split.settlePool(pool, pledges);

        assertEq(IERC20(TUSD8).balanceOf(merchant), 3e6);
        assertEq(IERC20(TUSD8).balanceOf(p1), 9e6);
        assertEq(IERC20(TUSD8).balanceOf(p2), 9e6);
        assertEq(IERC20(TUSD8).balanceOf(p3), 9e6);
    }
}
