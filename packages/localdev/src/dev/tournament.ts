import {
  concatHex,
  isAddress,
  padHex,
  parseEther,
  toFunctionSelector,
  type Address,
  type Hex,
} from "viem";
import {
  decodePicks,
  encodeBracket,
  validateBracket,
  type TournamentStatus,
} from "@march-madness/client";
import scores from "../../../../data/2026/men/results.json";
import { mined, node, present, save, verifyNode, type Session } from "./chain";

export const results = encodeBracket(scores.map(([a, b]) => a > b));
export function replay(rounds: number, posted: Hex): TournamentStatus {
  const final = BigInt(posted) !== 0n;
  const picks = decodePicks(final ? posted : results);
  const until = final ? 63 : 64 - (64 >> rounds);
  return {
    games: picks.map((winner, gameIndex) => {
      if (gameIndex >= until) return { gameIndex, status: "upcoming" };
      const [team1, team2] = scores[gameIndex];
      return {
        gameIndex,
        status: "final",
        winner,
        score: !final || posted === results ? { team1, team2 } : undefined,
      };
    }),
  };
}

async function advanceTo(timestamp: bigint) {
  const delta = timestamp - (await node.getBlock()).timestamp;
  if (delta > 0n) {
    console.log(`Advancing shared sanvil time by ${delta}s`);
    await node.increaseTime({ seconds: Number(delta) });
    await node.mine({ blocks: 1 });
  }
}

export async function entrants({ mm }: Session) {
  const logs = await mm.getEvents.BracketSubmitted(
    {},
    { fromBlock: 0n, toBlock: "latest", strict: true },
  );
  return new Map(
    logs.map((log) => [
      log.args.account!.toLowerCase() as Address,
      log.blockNumber,
    ]),
  );
}

export async function info({ mm }: Session) {
  const [deadline, posted, count, scored, block, duration] = await Promise.all([
    mm.read.submissionDeadline(),
    mm.read.resultsPostedAt(),
    mm.read.numEntries(),
    mm.read.numScored(),
    node.getBlock(),
    mm.read.SCORING_DURATION(),
  ]);
  const phase =
    block.timestamp < deadline
      ? "open"
      : !posted
        ? "locked"
        : block.timestamp < posted + duration
          ? "scoring"
          : "payout";
  return { phase, deadline, posted, duration, count, scored };
}

export async function command(session: Session, action: string, arg?: string) {
  const { mm, owner, state, groups } = session;
  if ((await verifyNode()) !== owner || !(await present(session.main))) {
    throw new Error("Chain changed. Run refresh to reconnect.");
  }
  const { phase, deadline } = await info(session);
  switch (action) {
    case "fund":
      if (!arg || !isAddress(arg)) throw new Error("Usage: fund 0xAddress");
      await mined(
        await node.sendTransaction({
          account: owner,
          to: arg,
          value: parseEther("10"),
        }),
      );
      return;
    case "seed":
      if (phase !== "open") throw new Error("Submissions are closed.");
      // These public examples use the unlocked development accounts, never a user's wallet.
      for (const [i, account] of (await node.getAddresses())
        .slice(1, 4)
        .entries()) {
        if (await mm.read.hasEntry([account])) continue;
        const pick = [results, "0xffffffffffffffff", "0x8000000000000000"][
          i
        ] as Hex;
        const data = concatHex([
          toFunctionSelector("submitBracket(sbytes8)"),
          padHex(pick, { dir: "right" }),
        ]);
        await mined(
          await node.sendTransaction({
            account,
            to: mm.address,
            data,
            value: await mm.read.entryFee(),
          }),
        );
        await mined(
          await mm.write.setTag([["Replay", "Top", "Bottom"][i]], { account }),
        );
      }
      return;
    case "lock":
      return advanceTo(deadline + 1n);
    case "next":
      if (phase !== "locked" || (state.rounds ?? 0) >= 6)
        throw new Error("Run lock first, or results after the last round.");
      state.rounds = (state.rounds ?? 0) + 1;
      save(state);
      return;
    case "results": {
      const hex = arg ?? results;
      if (!validateBracket(hex))
        throw new Error("Expected a sentinel-prefixed bytes8 bracket.");
      if (phase !== "locked")
        throw new Error(
          "Lock submissions first. Results can only be posted once.",
        );
      await mined(await mm.write.submitResults([hex], { account: owner }));
      return;
    }
    case "score":
      if (phase !== "scoring")
        throw new Error(
          "Scoring requires posted results and an open scoring window.",
        );
      for (const account of (await entrants(session)).keys()) {
        if (!(await mm.read.isScored([account]))) {
          await mined(
            await mm.write.scoreBracket([account], { account: owner }),
          );
        }
      }
      for (let id = 1; id < (await groups.read.nextGroupId()); id++) {
        const group = await groups.read.getGroup([id]);
        if (group.entryFee === 0n) continue;
        for (const [index, member] of (
          await groups.read.getMembers([id])
        ).entries()) {
          if (!member.isScored)
            await mined(
              await groups.write.scoreEntry([id, index], { account: owner }),
            );
        }
      }
      return;
    case "post": {
      if (phase === "payout") return;
      if (phase === "open") await command(session, "lock");
      if (phase === "open" || phase === "locked")
        await command(session, "results");
      await command(session, "score");
      const { posted, duration } = await info(session);
      return advanceTo(posted + duration + 1n);
    }
    default:
      throw new Error("Unknown command. Type help for commands.");
  }
}
