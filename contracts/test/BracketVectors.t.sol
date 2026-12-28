// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {ByteBracket} from "../src/ByteBracket.sol";
import {MarchMadness} from "../src/MarchMadness.sol";
import {IMarchMadness} from "../src/IMarchMadness.sol";

/// @notice Read exactly the same fixtures as the TS and Rust tests.
/// vm.parseJson ABI-encodes struct fields in alphabetical key order.
contract BracketVectorsTest is Test {
    struct Bracket {
        string description;
        bytes encoded;
        string name;
        bool[] picks;
    }

    struct Score {
        bytes bracket;
        string description;
        uint256 expectedScore;
        bytes results;
    }

    string constant VECTORS = "../data/test-vectors/bracket-vectors.json";

    function test_goldenBrackets() public view {
        Bracket[] memory brackets = abi.decode(vm.parseJson(vm.readFile(VECTORS), ".brackets"), (Bracket[]));
        assertGt(brackets.length, 0);
        for (uint256 i; i < brackets.length; i++) {
            Bracket memory b = brackets[i];
            assertEq(b.encoded.length, 8);
            assertEq(b.picks.length, 63);
            uint64 bits = 1 << 63;
            for (uint8 game; game < 63; game++) {
                if (b.picks[game]) bits |= uint64(1) << game;
            }
            assertEq(bytes8(b.encoded), bytes8(bits), b.name);
            assertEq(_score(bytes8(bits), bytes8(bits)), 192, b.name);
        }
    }

    /// Compare the optimized bit masks to the actual team that advances
    /// from each game. A matching side alone cannot earn points.
    function testFuzz_scoreByTeam(uint64 picks, uint64 results) public pure {
        picks |= 1 << 63;
        results |= 1 << 63;
        uint8[127] memory predicted;
        uint8[127] memory actual;
        for (uint8 i; i < 64; i++) {
            predicted[i] = i;
            actual[i] = i;
        }
        uint256 points;
        uint256 game;
        for (uint256 count = 32; count > 0; count /= 2) {
            for (uint256 i; i < count; i++) {
                uint256 first = game * 2;
                predicted[64 + game] = predicted[first + ((picks >> game) & 1 == 1 ? 0 : 1)];
                actual[64 + game] = actual[first + ((results >> game) & 1 == 1 ? 0 : 1)];
                if (predicted[64 + game] == actual[64 + game]) points += 32 / count;
                game++;
            }
        }
        assertEq(_score(bytes8(picks), bytes8(results)), points);
    }

    function _score(bytes8 bracket, bytes8 results) internal pure returns (uint8) {
        return ByteBracket.getBracketScore(bracket, results, ByteBracket.getScoringMask(results));
    }

    MarchMadness mm;
    uint256 constant ENTRY_FEE = 1 ether;
    uint256 constant DEADLINE = 1000;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address charlie = address(0xC4A2);

    function setUp() public {
        vm.warp(100);
        mm = new MarchMadness(2026, ENTRY_FEE, DEADLINE);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(charlie, 10 ether);
    }

    function test_e2e_goldenScores() public {
        Score[] memory scores = abi.decode(vm.parseJson(vm.readFile(VECTORS), ".scoringTests"), (Score[]));
        assertGt(scores.length, 0);
        for (uint256 i; i < scores.length; i++) {
            Score memory s = scores[i];
            assertEq(s.bracket.length, 8);
            assertEq(s.results.length, 8);
            vm.warp(100);
            mm = new MarchMadness(2026, ENTRY_FEE, DEADLINE);
            vm.deal(alice, ENTRY_FEE);
            _submit(alice, uint64(bytes8(s.bracket)));
            vm.warp(DEADLINE + 1);
            mm.submitResults(bytes8(s.results));
            mm.scoreBracket(alice);
            assertEq(mm.scores(alice), s.expectedScore, s.description);
        }
    }

    /// @notice Verify the contract rejects brackets without sentinel bit
    function test_e2e_rejectNoSentinel() public {
        vm.prank(alice);
        vm.expectRevert(IMarchMadness.InvalidSentinelByte.selector);
        mm.submitBracket{value: ENTRY_FEE}(sbytes8(bytes8(0x7FFFFFFFFFFFFFFF)));
    }

    /// @notice Verify the contract rejects zero bracket (no sentinel)
    function test_e2e_rejectZeroBracket() public {
        vm.prank(alice);
        vm.expectRevert(IMarchMadness.InvalidSentinelByte.selector);
        mm.submitBracket{value: ENTRY_FEE}(sbytes8(bytes8(0x0000000000000000)));
    }

    /// @notice Payout test: perfect bracket wins the entire pool
    function test_e2e_perfectBracketWinsPool() public {
        bytes8 allChalk = bytes8(0xFFFFFFFFFFFFFFFF);

        _submit(alice, 0xFFFFFFFFFFFFFFFF); // perfect
        _submit(bob, 0x8000000000000000); // worst possible

        vm.warp(DEADLINE + 1);
        mm.submitResults(allChalk);

        mm.scoreBracket(alice);
        mm.scoreBracket(bob);

        assertEq(mm.scores(alice), 192);
        assertEq(mm.scores(bob), 0);
        assertEq(mm.winningScore(), 192);
        assertEq(mm.numWinners(), 1);

        // Fast-forward past scoring window
        vm.warp(DEADLINE + 1 + 7 days + 1);

        uint256 balanceBefore = alice.balance;
        vm.prank(alice);
        mm.collectWinnings();
        uint256 balanceAfter = alice.balance;

        // Alice should receive the entire pool (2 entries × 1 ETH)
        assertEq(balanceAfter - balanceBefore, 2 ether);
    }

    /// @notice Two brackets tie for the win, split the pool
    function test_e2e_tiedWinnersSplitPool() public {
        bytes8 cinderellaResults = bytes8(0xAEFEFFFEFFFFFFFE);

        // Both submit the cinderella bracket — both will score 192
        _submit(alice, 0xAEFEFFFEFFFFFFFE);
        _submit(bob, 0xAEFEFFFEFFFFFFFE);
        _submit(charlie, 0x8000000000000000); // loser

        vm.warp(DEADLINE + 1);
        mm.submitResults(cinderellaResults);

        mm.scoreBracket(alice);
        mm.scoreBracket(bob);
        mm.scoreBracket(charlie);

        assertEq(mm.numWinners(), 2);

        vm.warp(DEADLINE + 1 + 7 days + 1);

        uint256 aliceBefore = alice.balance;
        vm.prank(alice);
        mm.collectWinnings();

        uint256 bobBefore = bob.balance;
        vm.prank(bob);
        mm.collectWinnings();

        // Each winner gets 3 ETH / 2 = 1.5 ETH
        assertEq(alice.balance - aliceBefore, 1.5 ether);
        assertEq(bob.balance - bobBefore, 1.5 ether);
    }

    function _submit(address account, uint64 gameBits) internal {
        bytes8 bracket = bytes8(gameBits);
        vm.prank(account);
        mm.submitBracket{value: ENTRY_FEE}(sbytes8(bracket));
    }
}
