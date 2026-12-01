// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PQMultisig} from "../src/PQMultisig.sol";
import {PQVerify} from "../src/PQVerify.sol";
import {MockPQC} from "./mocks/MockPQC.sol";

contract Receiver {
    uint256 public pinged;

    function ping(uint256 x) external payable {
        pinged = x;
    }
}

contract PQMultisigTest is Test {
    address constant PQC = 0x0000000000000000000000000000000000000a01;

    PQMultisig wallet;
    MockPQC mock;
    Receiver receiver;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    address recipient = makeAddr("recipient");
    address thief = makeAddr("thief");

    struct PQKey {
        bytes pub;
        bytes32 secret;
    }

    PQKey aliceKey;
    PQKey bobKey;
    PQKey carolKey;
    PQKey thiefKey;

    uint256 constant SMALL = 1 ether;
    uint256 constant DAILY = 3 ether;
    uint256 constant DELAY = 2 days;
    uint256 constant FUNDS = 100 ether;

    // ------------------------------------------------------------- helpers

    function _key(string memory seed) internal returns (PQKey memory k) {
        k.pub = new bytes(PQVerify.PUBKEY_LENGTH);
        for (uint256 i; i < k.pub.length; i += 32) {
            bytes32 chunk = keccak256(abi.encodePacked(seed, i));
            for (uint256 j; j < 32 && i + j < k.pub.length; ++j) {
                k.pub[i + j] = chunk[j];
            }
        }
        k.secret = keccak256(abi.encodePacked("secret", seed));
        mock.register(k.pub, k.secret);
    }

    function _sign(PQKey memory k, bytes32 digest) internal pure returns (bytes memory sig) {
        sig = new bytes(PQVerify.SIGNATURE_LENGTH);
        bytes32 head = keccak256(abi.encodePacked(k.secret, abi.encodePacked(digest)));
        for (uint256 j; j < 32; ++j) {
            sig[j] = head[j];
        }
    }

    function _propose(address who, address to, uint256 value, bytes memory data)
        internal
        returns (uint256 id)
    {
        vm.prank(who);
        id = wallet.propose(to, value, data);
    }

    function _confirm(address who, uint256 id) internal {
        vm.prank(who);
        wallet.confirm(id);
    }

    /// propose by alice, confirm by bob -> 2-of-3 reached
    function _approved(address to, uint256 value, bytes memory data) internal returns (uint256 id) {
        id = _propose(alice, to, value, data);
        _confirm(bob, id);
    }

    function _execNoPQ(address who, uint256 id) internal {
        vm.prank(who);
        wallet.execute(id, address(0), "", "");
    }

    function _execPQ(address who, uint256 id, address signer, PQKey memory k) internal {
        bytes memory sig = _sign(k, wallet.pqDigest(id));
        vm.prank(who);
        wallet.execute(id, signer, k.pub, sig);
    }

    /// Builds the signature first, so expectRevert attaches to execute() and not to pqDigest().
    function _execPQReverts(address who, uint256 id, address signer, PQKey memory k, bytes memory err)
        internal
    {
        bytes memory sig = _sign(k, wallet.pqDigest(id));
        vm.prank(who);
        vm.expectRevert(err);
        wallet.execute(id, signer, k.pub, sig);
    }

    function setUp() public {
        vm.etch(PQC, type(MockPQC).runtimeCode);
        mock = MockPQC(PQC);
        receiver = new Receiver();

        aliceKey = _key("alice");
        bobKey = _key("bob");
        carolKey = _key("carol");
        thiefKey = _key("thief");

        address[] memory owners = new address[](3);
        owners[0] = alice;
        owners[1] = bob;
        owners[2] = carol;
        bytes32[] memory hashes = new bytes32[](3);
        hashes[0] = keccak256(aliceKey.pub);
        hashes[1] = keccak256(bobKey.pub);
        hashes[2] = keccak256(carolKey.pub);

        wallet = new PQMultisig(owners, hashes, 2, SMALL, DAILY, DELAY);
        vm.deal(address(wallet), FUNDS);
    }

    // --------------------------------------------------------- SMALL tier

    function test_Small_ExecutesWithEcdsaOnly() public {
        uint256 id = _approved(recipient, SMALL, "");
        assertEq(uint256(wallet.tierOf(id)), uint256(PQMultisig.Tier.Small));
        _execNoPQ(carol, id);
        assertEq(recipient.balance, SMALL);
        assertEq(wallet.spentToday(), SMALL);
    }

    function test_Small_NeedsThreshold() public {
        uint256 id = _propose(alice, recipient, SMALL, "");
        vm.expectRevert(PQMultisig.BelowThreshold.selector);
        _execNoPQ(alice, id);
    }

    function test_Small_DailyBudgetCapsSplitTransfers() public {
        for (uint256 i; i < 3; ++i) {
            _execNoPQ(alice, _approved(recipient, SMALL, ""));
        }
        uint256 id = _approved(recipient, SMALL, "");
        vm.expectRevert(abi.encodeWithSelector(PQMultisig.DailyLimitExceeded.selector, 0));
        _execNoPQ(alice, id);
        assertEq(recipient.balance, DAILY);
    }

    function test_Small_BudgetResetsAfterADay() public {
        for (uint256 i; i < 3; ++i) {
            _execNoPQ(alice, _approved(recipient, SMALL, ""));
        }
        uint256 id = _approved(recipient, SMALL, "");
        vm.warp(block.timestamp + 1 days);
        _execNoPQ(alice, id);
        assertEq(recipient.balance, DAILY + SMALL);
    }

    function test_Small_OverBudgetCanStillGoThroughWithPQ() public {
        for (uint256 i; i < 3; ++i) {
            _execNoPQ(alice, _approved(recipient, SMALL, ""));
        }
        uint256 id = _approved(recipient, SMALL, "");
        _execPQ(alice, id, bob, bobKey);
        assertEq(recipient.balance, DAILY + SMALL);
        assertEq(wallet.spentToday(), DAILY, "PQ path does not consume the ECDSA budget");
    }

    // --------------------------------------------------------- LARGE tier

    function test_Large_RevertsWithoutPQ() public {
        uint256 id = _approved(recipient, 10 ether, "");
        assertEq(uint256(wallet.tierOf(id)), uint256(PQMultisig.Tier.Large));
        vm.expectRevert(PQMultisig.PQSignatureRequired.selector);
        _execNoPQ(alice, id);
    }

    function test_Large_ExecutesWithPQ() public {
        uint256 id = _approved(recipient, 10 ether, "");
        _execPQ(carol, id, alice, aliceKey);
        assertEq(recipient.balance, 10 ether);
        assertTrue(wallet.getProposal(id).executed);
    }

    function test_Large_ContractCallIsLargeEvenWithZeroValue() public {
        bytes memory data = abi.encodeCall(Receiver.ping, (42));
        uint256 id = _approved(address(receiver), 0, data);
        assertEq(uint256(wallet.tierOf(id)), uint256(PQMultisig.Tier.Large));
        vm.expectRevert(PQMultisig.PQSignatureRequired.selector);
        _execNoPQ(alice, id);
        _execPQ(alice, id, bob, bobKey);
        assertEq(receiver.pinged(), 42);
    }

    function test_Large_RejectsSignatureFromWrongSecret() public {
        uint256 id = _approved(recipient, 10 ether, "");
        // right public key, signature made with a different secret
        PQKey memory forged = PQKey({pub: aliceKey.pub, secret: thiefKey.secret});
        bytes memory sig = _sign(forged, wallet.pqDigest(id));
        vm.prank(alice);
        vm.expectRevert(PQMultisig.PQSignatureInvalid.selector);
        wallet.execute(id, alice, aliceKey.pub, sig);
    }

    function test_Large_RejectsUnregisteredKey() public {
        uint256 id = _approved(recipient, 10 ether, "");
        bytes memory sig = _sign(thiefKey, wallet.pqDigest(id));
        vm.prank(alice);
        vm.expectRevert(PQMultisig.PQKeyMismatch.selector);
        wallet.execute(id, alice, thiefKey.pub, sig);
    }

    function test_Large_RejectsReplayFromAnotherProposal() public {
        uint256 first = _approved(recipient, 10 ether, "");
        uint256 second = _approved(recipient, 10 ether, "");
        bytes memory sigForFirst = _sign(aliceKey, wallet.pqDigest(first));
        vm.prank(alice);
        vm.expectRevert(PQMultisig.PQSignatureInvalid.selector);
        wallet.execute(second, alice, aliceKey.pub, sigForFirst);
    }

    function test_Large_CannotExecuteTwice() public {
        uint256 id = _approved(recipient, 10 ether, "");
        bytes memory sig = _sign(aliceKey, wallet.pqDigest(id));
        vm.prank(alice);
        wallet.execute(id, alice, aliceKey.pub, sig);
        vm.prank(alice);
        vm.expectRevert(PQMultisig.ProposalClosed.selector);
        wallet.execute(id, alice, aliceKey.pub, sig);
    }

    function test_Large_PQSignerMustHaveConfirmed() public {
        uint256 id = _approved(recipient, 10 ether, ""); // alice + bob confirmed, carol did not
        _execPQReverts(
            alice, id, carol, carolKey, abi.encodeWithSelector(PQMultisig.PQSignerInvalid.selector)
        );
    }

    function test_Large_RejectsWrongSignatureLength() public {
        uint256 id = _approved(recipient, 10 ether, "");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PQVerify.PQBadSignatureLength.selector, 64));
        wallet.execute(id, alice, aliceKey.pub, new bytes(64));
    }

    // ------------------------------------------- fail-closed precompile

    function test_InactivePrecompileFailsClosed() public {
        uint256 id = _approved(recipient, 10 ether, "");
        bytes memory sig = _sign(aliceKey, wallet.pqDigest(id));
        // Simulate mainnet today: address has no active precompile, call returns success + empty data.
        vm.etch(PQC, "");
        vm.prank(alice);
        vm.expectRevert(PQVerify.PQPrecompileUnavailable.selector);
        wallet.execute(id, alice, aliceKey.pub, sig);
        assertEq(recipient.balance, 0);
    }

    // ------------------------------------------------------ CRITICAL tier

    function test_Critical_AdminFunctionsOnlyCallableByWallet() public {
        vm.prank(alice);
        vm.expectRevert(PQMultisig.NotSelf.selector);
        wallet.setLimits(100 ether, 100 ether);
    }

    function test_Critical_NeedsTimelockAndPQ() public {
        address dave = makeAddr("dave");
        PQKey memory daveKey = _key("dave");
        bytes memory data = abi.encodeCall(PQMultisig.addOwner, (dave, keccak256(daveKey.pub)));
        uint256 id = _approved(address(wallet), 0, data);
        assertEq(uint256(wallet.tierOf(id)), uint256(PQMultisig.Tier.Critical));

        uint256 readyAt = block.timestamp + DELAY;
        bytes memory sig = _sign(aliceKey, wallet.pqDigest(id));

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PQMultisig.TimelockActive.selector, readyAt));
        wallet.execute(id, alice, aliceKey.pub, sig);

        vm.warp(readyAt);
        vm.expectRevert(PQMultisig.PQSignatureRequired.selector);
        _execNoPQ(alice, id);

        vm.prank(alice);
        wallet.execute(id, alice, aliceKey.pub, sig);
        assertTrue(wallet.isOwner(dave));
        assertEq(wallet.owners().length, 4);
    }

    function test_Critical_CancelStopsQueuedChange() public {
        bytes memory data = abi.encodeCall(PQMultisig.setLimits, (50 ether, 50 ether));
        uint256 id = _approved(address(wallet), 0, data);
        vm.prank(carol);
        wallet.cancel(id);
        vm.warp(block.timestamp + DELAY);
        _execPQReverts(alice, id, alice, aliceKey, abi.encodeWithSelector(PQMultisig.ProposalClosed.selector));
    }

    function test_Critical_LoweredThresholdCannotSkipTimelock() public {
        // Lower threshold to 1 through a proper critical proposal.
        uint256 lower = _approved(address(wallet), 0, abi.encodeCall(PQMultisig.changeThreshold, (1)));
        vm.warp(block.timestamp + DELAY);
        _execPQ(alice, lower, alice, aliceKey);

        // With threshold 1, propose() alone reaches the threshold and starts the timelock;
        // a single owner still cannot make a critical change before it expires.
        uint256 id = _propose(alice, address(wallet), 0, abi.encodeCall(PQMultisig.setTimelock, (0)));
        bytes memory sig = _sign(aliceKey, wallet.pqDigest(id));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PQMultisig.TimelockActive.selector, block.timestamp + DELAY));
        wallet.execute(id, alice, aliceKey.pub, sig);
    }

    function test_Critical_UnqueuedProposalMustQueueFirst() public {
        // alice proposes at threshold 2 -> not queued
        uint256 id = _propose(alice, address(wallet), 0, abi.encodeCall(PQMultisig.setTimelock, (0)));
        // threshold lowered to 1 through a separate fully-approved critical proposal
        uint256 lower = _approved(address(wallet), 0, abi.encodeCall(PQMultisig.changeThreshold, (1)));
        vm.warp(block.timestamp + DELAY);
        _execPQ(alice, lower, alice, aliceKey);

        assertEq(wallet.getProposal(id).queuedAt, 0);
        bytes memory sig = _sign(aliceKey, wallet.pqDigest(id));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PQMultisig.TimelockActive.selector, type(uint256).max));
        wallet.execute(id, alice, aliceKey.pub, sig);

        vm.prank(alice);
        wallet.queue(id);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        wallet.execute(id, alice, aliceKey.pub, sig);
        assertEq(wallet.timelockDelay(), 0);
    }

    function test_RemovedOwnerConfirmationStopsCounting() public {
        uint256 pending = _approved(recipient, SMALL, ""); // alice + bob
        uint256 rm = _approved(address(wallet), 0, abi.encodeCall(PQMultisig.removeOwner, (bob)));
        vm.warp(block.timestamp + DELAY);
        _execPQ(alice, rm, alice, aliceKey);
        assertFalse(wallet.isOwner(bob));
        assertEq(wallet.confirmationCount(pending), 1);
        vm.expectRevert(PQMultisig.BelowThreshold.selector);
        _execNoPQ(alice, pending);
    }

    // ---------------------------------------------------------- rotation

    function test_RotatePQKey_RequiresOldKey() public {
        PQKey memory newKey = _key("alice-v2");
        bytes32 newHash = keccak256(newKey.pub);

        // ECDSA key alone (signing with a key that is not the current one) cannot rotate
        bytes memory bad = _sign(thiefKey, wallet.rotateDigest(alice, newHash));
        vm.prank(alice);
        vm.expectRevert(PQMultisig.PQKeyMismatch.selector);
        wallet.rotatePQKey(newHash, thiefKey.pub, bad);

        bytes memory good = _sign(aliceKey, wallet.rotateDigest(alice, newHash));
        vm.prank(alice);
        wallet.rotatePQKey(newHash, aliceKey.pub, good);
        assertEq(wallet.pqKeyHash(alice), newHash);

        // old signature cannot be replayed (nonce moved on)
        vm.prank(alice);
        vm.expectRevert(PQMultisig.PQKeyMismatch.selector);
        wallet.rotatePQKey(newHash, aliceKey.pub, good);

        // old key no longer approves large transfers, new one does
        uint256 id = _approved(recipient, 10 ether, "");
        _execPQReverts(alice, id, alice, aliceKey, abi.encodeWithSelector(PQMultisig.PQKeyMismatch.selector));
        _execPQ(alice, id, alice, newKey);
        assertEq(recipient.balance, 10 ether);
    }

    // ------------------------------------------------- the headline test

    /// Q-Day: the attacker holds the ECDSA key of EVERY owner but no ML-DSA key.
    function test_QDay_AttackerWithAllEcdsaKeysCannotDrain() public {
        address[3] memory stolen = [alice, bob, carol];

        // 1. Drain everything in one go -> needs PQ.
        uint256 drain = _propose(stolen[0], thief, FUNDS, "");
        _confirm(stolen[1], drain);
        _confirm(stolen[2], drain);
        vm.expectRevert(PQMultisig.PQSignatureRequired.selector);
        _execNoPQ(stolen[0], drain);

        // 2. Present the attacker's own PQ key -> not the registered key.
        bytes memory sig = _sign(thiefKey, wallet.pqDigest(drain));
        vm.prank(stolen[0]);
        vm.expectRevert(PQMultisig.PQKeyMismatch.selector);
        wallet.execute(drain, stolen[0], thiefKey.pub, sig);

        // 3. Swap an owner's PQ key for the attacker's -> needs the current PQ key.
        bytes32 thiefHash = keccak256(thiefKey.pub);
        bytes memory rot = _sign(thiefKey, wallet.rotateDigest(alice, thiefHash));
        vm.prank(alice);
        vm.expectRevert(PQMultisig.PQKeyMismatch.selector);
        wallet.rotatePQKey(thiefHash, thiefKey.pub, rot);

        // 4. Raise the limits / add themselves as owner -> CRITICAL, needs PQ.
        uint256 raise =
            _propose(stolen[0], address(wallet), 0, abi.encodeCall(PQMultisig.setLimits, (FUNDS, FUNDS)));
        _confirm(stolen[1], raise);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(PQMultisig.PQSignatureRequired.selector);
        _execNoPQ(stolen[0], raise);

        // 5. Approve a token / call a contract -> LARGE, needs PQ.
        uint256 call = _propose(stolen[0], address(receiver), 0, abi.encodeCall(Receiver.ping, (1)));
        _confirm(stolen[1], call);
        vm.expectRevert(PQMultisig.PQSignatureRequired.selector);
        _execNoPQ(stolen[0], call);

        // 6. Salami attack: many small transfers -> capped by the daily budget.
        uint256 stolenTotal;
        for (uint256 i; i < 10; ++i) {
            uint256 id = _propose(stolen[0], thief, SMALL, "");
            _confirm(stolen[1], id);
            vm.prank(stolen[0]);
            try wallet.execute(id, address(0), "", "") {
                stolenTotal += SMALL;
            } catch {}
        }
        assertEq(stolenTotal, DAILY);
        assertEq(thief.balance, DAILY);
        assertEq(address(wallet).balance, FUNDS - DAILY, "97% of the treasury survives day one");
    }

    // -------------------------------------------------------------- fuzz

    /// Without PQ, total outflow inside one day can never exceed the daily limit.
    function testFuzz_EcdsaOnlyOutflowNeverExceedsDailyLimit(uint256[8] memory amounts) public {
        uint256 before = address(wallet).balance;
        for (uint256 i; i < amounts.length; ++i) {
            uint256 amount = bound(amounts[i], 0, 5 ether);
            uint256 id = _approved(recipient, amount, "");
            vm.prank(alice);
            try wallet.execute(id, address(0), "", "") {} catch {}
        }
        assertLe(before - address(wallet).balance, DAILY);
    }
}
