// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ZeroLockSplit} from "../src/ZeroLockSplit.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

contract DeployZeroLock is Script {
    address private constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external returns (ZeroLockSplit split) {
        vm.startBroadcast();

        address tokenAddr;
        if (block.chainid == 44005 || block.chainid == 440050) {
            tokenAddr = TUSD8;
        } else {
            tokenAddr = address(new MockUSD8());
            console2.log("MockUSD8 deployed:", tokenAddr);
        }

        split = new ZeroLockSplit(IERC20(tokenAddr));
        vm.stopBroadcast();

        console2.log("ZeroLockSplit deployed:", address(split));
        console2.log("Token:", tokenAddr);
        console2.log("Chain ID:", block.chainid);
        console2.log("Deploy block:", block.number);
    }
}
