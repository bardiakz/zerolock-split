// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract FundDemoWallets is Script {
    IERC20 private constant TUSD8 = IERC20(0x456569838f1d43009A91ebA4263147Afd7233483);

    function run(address relayer, address a1, address a2, address a3) external {
        vm.startBroadcast();
        (bool ok0,) = payable(relayer).call{value: 0.25 ether}("");
        require(ok0, "relayer gas failed");

        address[3] memory agents = [a1, a2, a3];
        for (uint256 i = 0; i < 3; ++i) {
            (bool ok,) = payable(agents[i]).call{value: 0.05 ether}("");
            require(ok, "agent gas failed");
            require(TUSD8.transfer(agents[i], 500_000), "agent tusd8 failed");
        }
        vm.stopBroadcast();
    }
}
