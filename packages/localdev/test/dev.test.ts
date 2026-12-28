import { expect, test } from "bun:test";
import { execFileSync } from "child_process";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { scoreBracketPartial } from "@march-madness/client";
import { impact, sync } from "../src/dev/sync";
import { reusable } from "../src/dev/chain";
import { results, replay } from "../src/dev/tournament";

test("replay publishes only completed rounds and matches the real 2026 bracket", () => {
  expect(results).toBe("0x9cdd5503fde9adfd");
  const empty = "0x0000000000000000";
  for (const [round, finals] of [0, 32, 48, 56, 60, 62, 63].entries()) {
    const status = replay(round, empty);
    expect(status.games.filter((g) => g.status === "final")).toHaveLength(
      finals,
    );
    expect(
      status.games
        .slice(finals)
        .every((g) => g.winner === undefined && !g.score),
    ).toBe(true);
  }
  const completed = replay(0, results);
  expect(completed.games[62].score).toEqual({ team1: 63, team2: 69 });
  expect(scoreBracketPartial(results, completed).current).toBe(192);
  expect(scoreBracketPartial("0xffffffffffffffff", completed).current).toBe(66);
  expect(scoreBracketPartial("0x8000000000000000", completed).current).toBe(10);
  const custom = replay(3, "0xffffffffffffffff");
  expect(custom.games.every((g) => g.winner && !g.score)).toBe(true);
});

test("only compiler inputs trigger a contract build, including transitive Solidity dependencies", () => {
  expect(
    impact([
      "packages/web/src/main.tsx",
      "packages/client/src/abi.ts",
      "contracts/test/Scoring.t.sol",
    ]),
  ).toBe("ui");
  expect(impact(["contracts/src/ByteBracket.sol", "README.md"])).toBe("build");
  expect(impact(["contracts/foundry.toml"])).toBe("build");
  expect(
    impact(["contracts/src/MarchMadness.sol", "packages/web/package.json"]),
  ).toBe("restart");
});

test("reuse requires matching code, parent and a live deployment", async () => {
  const saved = {
    address: "0x11",
    build: "0xaa",
    code: "0xbb",
    hash: "0xcc",
  } as const;
  const live = async () => true;
  expect(await reusable(saved, "0xaa", undefined, live)).toBe(true);
  expect(await reusable(saved, "0xdd", undefined, live)).toBe(false);
  expect(await reusable(saved, "0xaa", undefined, async () => false)).toBe(
    false,
  );
  const groups = { ...saved, parent: "0x22" } as const;
  expect(await reusable(groups, "0xaa", "0x22", live)).toBe(true);
  expect(await reusable(groups, "0xaa", "0x33", live)).toBe(false);
  // RPC outages must halt the refresh rather than trigger a new contest.
  await expect(
    reusable(saved, "0xaa", undefined, async () => {
      throw Error("RPC unavailable");
    }),
  ).rejects.toThrow("RPC unavailable");
});

test("sync follows the same branch, only fast-forwards, and leaves local edits alone", async () => {
  const temp = mkdtempSync(join(tmpdir(), "mm-sync-"));
  const branch = "cdai__fixture";
  const remote = join(temp, "origin");
  const local = join(temp, "local");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd, encoding: "utf8" },
    ).trim();
  function commit(cwd: string, name: string) {
    writeFileSync(join(cwd, name), name);
    git(cwd, "add", name);
    git(cwd, "commit", "-qm", name);
  }
  try {
    git(temp, "init", "-q", "-b", branch, remote);
    commit(remote, "base");
    git(temp, "clone", "-q", remote, local);
    commit(remote, "ui.tsx");
    expect(await sync(local, branch)).toBe("ui");
    expect(await sync(local, branch)).toBeNull();
    const original = git(local, "rev-parse", "HEAD");
    commit(remote, "next");
    writeFileSync(join(local, "ui.tsx"), "unsaved");
    await expect(sync(local, branch)).rejects.toThrow("Sync paused");
    expect(git(local, "rev-parse", "HEAD")).toBe(original);
    git(local, "commit", "-qam", "local");
    await expect(sync(local, branch)).rejects.toThrow();
    expect(git(local, "log", "-1", "--format=%s")).toBe("local");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
