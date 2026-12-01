// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {PQMultisig} from "../src/PQMultisig.sol";

/// Deploy to QoreChain testnet (diana, EVM chain ID 9800).
///
///   OWNERS=0xA,0xB,0xC
///   PQ_KEY_HASHES=0x..,0x..,0x..     (node scripts/pq.mjs info <name>)
///   THRESHOLD=2  SMALL_TX_LIMIT=1000000000000000000  DAILY_LIMIT=3000000000000000000  TIMELOCK=3600
///   cd contracts && forge script script/Deploy.s.sol --rpc-url diana --private-key $DEPLOYER_KEY --broadcast
///
/// QoreChain needs an open, UNSCOPED EVM window on the deployer account before contract creation.
contract Deploy is Script {
    function run() external returns (PQMultisig wallet) {
        address[] memory owners = vm.envAddress("OWNERS", ",");
        bytes32[] memory hashes = vm.envBytes32("PQ_KEY_HASHES", ",");
        uint256 threshold = vm.envOr("THRESHOLD", uint256(2));
        uint256 small = vm.envOr("SMALL_TX_LIMIT", uint256(1 ether));
        uint256 daily = vm.envOr("DAILY_LIMIT", uint256(3 ether));
        uint256 delay = vm.envOr("TIMELOCK", uint256(1 hours));

        vm.startBroadcast();
        wallet = new PQMultisig(owners, hashes, threshold, small, daily, delay);
        vm.stopBroadcast();

        console.log("PQMultisig deployed at", address(wallet));
    }
}
