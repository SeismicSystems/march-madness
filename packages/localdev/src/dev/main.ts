import { execFileSync } from "child_process";
import { resolve } from "path";
import { createInterface } from "readline";
import { createServer } from "vite";
import {
  buildContracts,
  deploy,
  present,
  root,
  rpc,
  verifyNode,
  type Session,
} from "./chain";
import { command, info } from "./tournament";
import { localApi } from "./api";
import { sync } from "./sync";

const help = `
  status             Show chain, deployment, deadline and scoring progress
  refresh            Check for updates now and recheck the deployment
  fund 0xAddress     Send 10 local ETH to a test wallet
  seed               Add three public sample brackets before lock
  lock               Close submissions and reveal entries
  next               Replay one round of the 2026 games (repeat up to six)
  results [0xHex]    Post final 2026 results or custom bytes8 once after lock
  score              Grade all remaining entries and paid groups
  post               Finish through scoring and open payouts
  reset              Deploy a fresh contest without wiping the wallet chain
  help, quit         Show commands or stop this app only

  lock and post advance the shared sanvil clock for all apps.
`;

async function serve(session: Session) {
  Object.assign(process.env, {
    VITE_CHAIN_ID: "31337",
    VITE_RPC_URL: rpc,
    VITE_PRIVY_APP_ID: "",
    VITE_CONTRACT_ADDRESS: session.mm.address,
    VITE_GROUPS_CONTRACT_ADDRESS: session.groups.address,
    VITE_MIRROR_CONTRACT_ADDRESS: session.mirror.address,
    VITE_API_BASE: "/mm-api",
    VITE_MM_LOCAL: "1",
  });
  const server = await createServer({
    root: resolve(root, "packages/web"),
    server: { host: "localhost", port: 5174, strictPort: true },
    clearScreen: false,
    plugins: [
      {
        name: "mm-local-api",
        configureServer(vite) {
          vite.middlewares.use("/mm-api", async (req, res) => {
            res.setHeader("Content-Type", "application/json");
            res.setHeader("Cache-Control", "no-store");
            try {
              const data = await localApi(session, req.url ?? "");
              res.statusCode = data == null ? 404 : 200;
              res.end(JSON.stringify(data));
            } catch (e) {
              console.error(e);
              res.statusCode = 503;
              res.end(
                JSON.stringify({ error: "Check sanvil, then run refresh" }),
              );
            }
          });
        },
      },
    ],
  });
  await server.listen();
  return server;
}

async function main() {
  const flags = process.argv.slice(2);
  if (flags.some((f) => !["--no-open", "--no-sync"].includes(f))) {
    throw new Error("Usage: scripts/mm dev [--no-sync] [--no-open]");
  }
  const branch = flags.includes("--no-sync")
    ? null
    : execFileSync("git", ["branch", "--show-current"], {
        cwd: root,
        encoding: "utf8",
      }).trim();
  if (branch !== null && (await sync(root, branch)) === "restart") return 75;
  await verifyNode();
  buildContracts();
  let session = await deploy();
  let server = await serve(session);
  if (!flags.includes("--no-open") && !process.env.MM_RESTART)
    server.openBrowser();

  async function status() {
    const { phase, deadline, count, scored } = await info(session);
    const round =
      phase === "locked"
        ? ` • ${session.state.rounds ?? 0}/6 rounds replayed`
        : "";
    console.log(`http://localhost:5174/ • ${rpc} • ${session.mm.address}
${phase}${round} • lock ${new Date(Number(deadline) * 1000).toISOString()} • ${count} entries • ${scored} scored`);
  }

  let rebuild = false;
  async function refresh(manual: boolean, reset = false) {
    const change = branch !== null && !reset ? await sync(root, branch) : null;
    if (change === "restart") return 75;
    rebuild ||= manual || change === "build";
    if (!rebuild && (await present(session.main))) {
      if (change) console.log("UI updated. Keeping the current contest.");
      return;
    }
    if (rebuild) buildContracts();
    const updated = await deploy(reset);
    if (
      updated.main.hash === session.main.hash &&
      updated.groups.address === session.groups.address &&
      updated.mirror.address === session.mirror.address
    ) {
      rebuild = false;
      if (manual) server.ws.send({ type: "full-reload" });
      return;
    }
    await server.close();
    session = updated;
    server = await serve(session);
    rebuild = false;
    await status();
  }

  console.log(
    branch ? `Following origin/${branch} every 30s` : "Git sync disabled",
    help,
  );
  await status();
  const cli = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "mm › ",
  });
  let busy = false;
  let timer: ReturnType<typeof setInterval>;
  async function run(line: string, automatic = false) {
    if (busy) {
      if (!automatic)
        console.log("Please wait for the current command to finish.");
      return;
    }
    busy = true;
    try {
      const [action, arg] = line.trim().split(/\s+/);
      if (["quit", "q", "exit"].includes(action)) return cli.close();
      if (["help", "?"].includes(action)) console.log(help);
      else if (action === "refresh" || action === "reset") {
        if ((await refresh(!automatic, action === "reset")) === 75) {
          process.exitCode = 75;
          cli.close();
        }
      } else if (action) {
        if (action !== "status") {
          await command(session, action, arg);
          server.ws.send({ type: "full-reload" });
        }
        await status();
      }
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
    } finally {
      busy = false;
      if (!automatic) cli.prompt();
    }
  }

  cli.on("line", (line) => void run(line));
  cli.on("SIGINT", () => cli.close());
  process.once("SIGTERM", () => cli.close());
  timer = setInterval(() => void run("refresh", true), 30_000);
  cli.prompt();
  await new Promise<void>((done) => cli.once("close", () => done()));
  clearInterval(timer);
  await server.close();
  return process.exitCode ?? 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
