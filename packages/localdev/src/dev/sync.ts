import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync } from "fs";
import { resolve } from "path";

export function impact(paths: string[]) {
  if (
    paths.some((p) =>
      /^(data\/2026\/men\/results\.json$|scripts\/mm$|packages\/localdev\/|bun\.lockb?$|(.+\/)?package\.json$)/.test(
        p,
      ),
    )
  ) {
    return "restart";
  }
  if (
    paths.some((p) =>
      /^(contracts\/(src\/|lib\/|foundry\.toml$|mise\.toml$|remappings\.txt$)|mise\.toml$)/.test(
        p,
      ),
    )
  ) {
    return "build";
  }
  return "ui";
}

export async function sync(root: string, branch: string) {
  const git = async (...args: string[]) =>
    (
      await promisify(execFile)("git", args, {
        cwd: root,
        timeout: 30_000,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_SSH_COMMAND:
            process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes",
        },
      })
    ).stdout.trim();
  const check = async () => {
    const dir = await git("rev-parse", "--absolute-git-dir");
    if (
      [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "BISECT_LOG",
      ].some((marker) => existsSync(resolve(dir, marker))) ||
      !branch ||
      (await git("branch", "--show-current")) !== branch ||
      (await git("status", "--porcelain", "--ignore-submodules=none"))
    ) {
      throw new Error(
        "Sync paused. Use a clean checkout on the starting branch, or --no-sync.",
      );
    }
    return git("rev-parse", "HEAD");
  };
  const before = await check();
  const upstream = `refs/remotes/origin/${branch}`;
  await git(
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "origin",
    `+refs/heads/${branch}:${upstream}`,
  );
  const after = await git("rev-parse", "--verify", upstream);
  if (before === after) return null;
  const changes = (
    await git("diff", "--name-only", "-z", "--no-renames", before, after)
  ).split("\0");
  if (
    changes.includes(".gitmodules") ||
    changes.some((p) => p.startsWith("contracts/lib/"))
  ) {
    throw new Error(
      "Submodule change detected. Update the checkout and its submodules manually.",
    );
  }
  if ((await check()) !== before)
    throw new Error("Checkout changed during fetch. Retry refresh.");
  await git("merge-base", "--is-ancestor", before, after);
  await git(
    "merge",
    "--ff-only",
    "--no-autostash",
    "--no-overwrite-ignore",
    after,
  );
  console.log(`Updated ${branch} to ${after.slice(0, 8)}`);
  return impact(changes);
}
