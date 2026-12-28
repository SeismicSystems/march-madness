# March Madness 2027 on Seismic

A private, on-chain NCAA March Madness bracket contest built on the [Seismic Network](https://seismic.systems) — where your bracket picks are hidden until the tournament starts.

The [testnet site](https://brackets.seismictest.net) hosts the previous contest. Use [local testing](#local-testing) for 2027 development.

## Credits

Built on [jimpo's march-madness-dapp](https://github.com/jimpo/march-madness-dapp). The bracket encoding and scoring use his ByteBracket library directly, which implements the compact scoring algorithm by [pursuingpareto](https://gist.github.com/pursuingpareto/b15f1197d96b1a2bbc48). jimpo's original project ran on Ethereum with Truffle; we've ported it to Seismic with modern tooling.

Aside from ripping a bunch of contracts from Jim: this whole thing was super obviously vibe coded.

## How It Works

1. **Connect** — Connect the Seismic Wallet browser extension. On compatible networks, existing ECDSA users can also sign in via Privy.
2. **Pick** — Fill out your 64-team bracket through our web interface
3. **Submit** — Your bracket is encrypted on-chain using Seismic's shielded types. Nobody can see your picks until the deadline.
4. **Compete** — After the bracket lock deadline, all brackets are revealed. As games are played, brackets are scored using jimpo's ByteBracket algorithm.
5. **Win** — The entry (or entries) with the highest score split the prize pool equally.

### Connecting a wallet

For local testing, load the unpacked extension built by the wallet repo's
`scripts/wallet dev` and select **Seismic Anvil**. The wallet preview tab
cannot inject a provider. Click **Connect Seismic Wallet** and approve the
site in the extension. Loading private picks before the deadline requires
a separate signed-read approval. Disconnecting revokes site permissions.

Leave `VITE_PRIVY_APP_ID` empty on the local post-quantum node. Setting it
enables a secondary Privy login for legacy ECDSA users on ECDH networks.
Seismic Wallet handles encryption and signing directly on both network types.

### Privacy

On regular blockchains, bracket picks would be visible to everyone — giving late submitters an unfair advantage. Seismic solves this with **shielded types** (`sbytes8`): your bracket is encrypted on-chain and only revealed after the submission deadline. No commit-reveal scheme needed.

### Scoring

Scoring follows jimpo's ByteBracket algorithm:

- **Round of 64**: 1 point per correct pick (32 games)
- **Round of 32**: 2 points per correct pick (16 games)
- **Sweet 16**: 4 points per correct pick (8 games)
- **Elite 8**: 8 points per correct pick (4 games)
- **Final Four**: 16 points per correct pick (2 games)
- **Championship**: 32 points (1 game)
- **Maximum possible score**: 192 points

A pick earns points when the predicted team wins that game. If a team loses, every subsequent pick for that team loses its points. See the [bracket encoding guide](docs/technical.md#bracket-encoding-bytebracket) for the bit layout and worked examples.

### Entry

- The 2027 test tournament uses the previous season’s teams and results as fixtures.
- The app reads the entry fee and submission deadline from the deployed contract.
- One entry per address. You can update your bracket before the deadline.

### Mirrors & Groups

Two separate contracts for side pools alongside the main contest:

- **Mirrors** (`BracketMirror`): Admin enters external brackets (bracket + slug) from off-chain pools (e.g. Yahoo Fantasy). No money, no scoring on-chain — purely for display. Admin sets a prize description for bookkeeping.
- **Groups** (`BracketGroups`): Creating a group auto-joins the creator (default name "CREATOR", editable). Other users self-join with their main-contract bracket. Optional password protection (`sbytes12(keccak256("your-password"))`). Optional entry fee creates a side-bet prize pool. Winners split the pool after scoring.

## Tech Stack

| Layer           | Technology                                                            |
| --------------- | --------------------------------------------------------------------- |
| Smart Contracts | Seismic Solidity (ssolc) + sforge                                     |
| Client Library  | TypeScript + seismic-viem                                             |
| Frontend        | React + Vite + Tailwind + seismic-react                               |
| Auth            | Seismic Wallet (default) + optional Privy for legacy ECDSA accounts   |
| Indexer         | Rust (event listener + backfill)                                      |
| Server          | Rust (HTTP, serves indexed data + tournament status + forecasts)      |
| Forecaster      | Rust (Monte Carlo multi-pool win probability simulator via Redis)     |
| Calibrator      | Rust (goose fitting via market-making loss against Kalshi orderbooks) |
| NCAA Feed       | Rust (live score polling → Redis)                                     |

## Pages

| Route                       | Description                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `/`                         | Bracket picker (pre-deadline) or own bracket with tournament overlay (post-deadline) |
| `/leaderboard`              | All entries ranked by score with current/max points, champion pick                   |
| `/groups/:slug/leaderboard` | Group-scoped leaderboard showing only that group's members                           |
| `/groups`                   | Create and join bracket groups (public or private with passphrase)                   |
| `/bracket/:address`         | Read-only bracket view for any player with tournament status overlay                 |

## Mirrors & Groups

In addition to the main bracket contest, the platform supports two types of sub-pools:

- **Mirrors** (`BracketMirror.sol`) — Admin-managed pools that mirror external bracket contests (e.g. Yahoo Fantasy). No money, no on-chain scoring. The admin enters brackets + slugs manually; all winner computation is off-chain. Entry slugs are unique within a mirror for URL-friendly lookup.
- **Groups** (`BracketGroups.sol`) — Linked sub-groups where members join with their main-contract bracket. Optional password protection (`sbytes12`, shielded) and entry fee with winner payout. Scoring delegates to the main contract to avoid double work.

Both contracts are deployed alongside MarchMadness via a unified deploy script. BracketGroups composes with MarchMadness through a minimal `IMarchMadness` interface.

## Project Structure

```
contracts/          — Seismic Solidity smart contracts (MarchMadness, BracketGroups, BracketMirror)
packages/
  client/           — TypeScript client library (bracket encoding, scoring, contract interaction)
  web/              — React web app (bracket UI, auth, leaderboard, bracket viewer)
  localdev/         — Local dev tools + integration tests
crates/
  seismic-march-madness/ — Shared library: types, scoring, simulation, tournament helpers
  kalshi/           — Kalshi odds ingestor (REST + WS + orderbook fetching)
  bracket-sim/      — Tournament simulation, calibration (CSV + market-making modes)
  indexer/          — Rust event listener (tracks bracket submissions)
  server/           — HTTP API server (entries + tournament status + forecasts)
  forecaster/       — Monte Carlo multi-pool win probability simulator
  ncaa-api/         — NCAA basketball API client (scoreboard + schedule + bracket)
  ncaa-feed/        — NCAA live score feed + bracket fetcher (fetch-bracket binary)
  mirror-importer/  — Import brackets from external platforms (Yahoo Fantasy) for BracketMirror
  populate/         — Migration binary: V1 contracts → V2 contracts
data/               — Tournament data, seed configs
docs/               — Technical docs, changeset log (auto-generated), prompt archive
.changeset/         — Pending changeset entries (merged on PR merge)
```

## Development

### Prerequisites

- [Bun](https://bun.sh) (TypeScript runtime & package manager)
- [Rust](https://rustup.rs) (for crates)
- [sforge/sanvil](https://docs.seismic.systems/getting-started/installation) (Seismic dev tools)

### Local testing

Run both commands on the machine with your browser. In the wallet checkout, run
`scripts/wallet dev`. Leave it running and load the extension as described
[above](#connecting-a-wallet). In a clean March Madness checkout, install
[Bun](https://bun.sh) and [mise](https://mise.jdx.dev), review the pinned
tool configuration, then run from the repository root.

```bash
# First run
git submodule update --init --recursive
mise trust
(cd contracts && mise trust)
mise install

# Each session
scripts/mm dev
```

Open [localhost:5174](http://localhost:5174) and connect Seismic Wallet.
The wallet demo can stay on port 5173. The launcher installs dependencies,
verifies the wallet's dual-signature sanvil at `127.0.0.1:8545` on chain 31337,
and uses unlocked development accounts. No .env, private key, Privy ID,
Redis, or Rust services are needed. The read-only local API supplies entries,
group membership, mirrors and results. Forecasts and the live NCAA feed are off.

Push your development commits to the same branch the testing machine has
checked out. Every 30 seconds the launcher fast-forwards from the matching
branch on the trusted `origin` remote. It pauses sync if the checkout is dirty
or diverged. Use `--no-sync` when editing locally and `--no-open` to keep the
browser closed. Vite picks up UI changes directly. A launcher or dependency
change restarts the tool.

**Contest state survives UI changes and launcher restarts** while the wallet
chain and `.mm-dev/deployment.json` survive. The launcher compares compiled
creation bytecode, verifies deployed code and receipts, and replaces only
changed or missing contracts. The groups contract also follows any new main
address. Comments, tests, and unrelated contracts leave main entries intact.
A wallet chain wipe or wallet dev shutdown discards its temporary chain.
Use `refresh` to reconnect after starting the wallet again.

Type one command at a time at the `mm ›` prompt. **`lock` and `post` advance
the shared chain clock**, including for other apps. Use a disposable test wallet.

| Command | Effect |
| --- | --- |
| `status` / `refresh` | Show progress or sync now and check the compiled contracts. |
| `fund 0xAddress` | Send 10 local ETH to an extension account. The entry fee is 1 local ETH. |
| `seed` | Add up to three sample picks using public transactions on unlocked accounts 1–3. |
| `lock` | End the one-hour submission window and reveal brackets. |
| `next` | Reveal one more round on the local leaderboard. Repeat up to six times. |
| `results` / `results 0x…` | After lock, post all 63 winners on chain once. Defaults to the replay. Custom bytes8 must have bit 63 set. |
| `score` | Score ungraded entries and paid groups while the scoring window is open. |
| `post` | Complete remaining steps through scoring and advance seven days to open payouts. |
| `reset` | Deploy a fresh contest, groups and mirror. Leave the wallet chain and its clock running. |
| `quit` | Stop the local page and console. |

Replay uses the [2026 NCAA men's bracket](https://www.ncaa.com/brackets/print/basketball-men/d1/2026)
in the order of `bracketIds` from `data/2026/men/tournament.json`.
Each pair in `results.json` holds the first and second team scores. The
encoded winners are `0x9cdd5503fde9adfd`. Only the final results go on chain.

### Standalone and legacy tools

These commands use the original ECDH toolchain and separate deployments.
Run them separately from the wallet's PQ session.

```bash
# Copy env template and fill in values
cp .env.example .env

# Build & test contracts
(cd contracts && mise run test)

# Install TS dependencies
bun install

# Run frontend dev server
(cd packages/web && bun dev)

# Populate local state for development (spawns sanvil, deploys via sforge, populates brackets)
bun p:pre                     # pre-submission (default): deploy with future deadline, no brackets
bun p:post                    # post-submission: brackets + results + partial scoring
bun p:grading                 # post-grading: full lifecycle including payouts

# Deploy to testnet — deploys + writes address to deployments.ts
bun deploy:testnet

# Or just write an already-deployed address
./scripts/deploy-testnet.sh --contract-address 0x1234...
```

### Environment

For legacy and testnet tools, environment variables live in a single `.env` file at the repo root. See `.env.example` for the full list. Vite loads from there via `envDir`, and the testnet deploy script sources it directly. The local populate script uses hardcoded anvil accounts — it does not need `DEPLOYER_PRIVATE_KEY`.

## Deployment

Production deployment docs, nginx config, and supervisor config live in `deploy/`. See [`deploy/README.md`](deploy/README.md) for full setup instructions.

## License

MIT
