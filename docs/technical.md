# Technical Architecture

## Bracket Encoding (ByteBracket)

A complete bracket is a `bytes8` value written as `0x` and 16 hex digits. Number the bits from the right, starting at zero. Game `i` belongs in bit `i`. The leftmost bit is always set to distinguish a submitted bracket from an empty entry.

| Numeric bits | Round |
| --- | --- |
| 0–31 | Round of 64 |
| 32–47 | Round of 32 |
| 48–55 | Sweet 16 |
| 56–59 | Elite Eight |
| 60–61 | Final Four |
| 62 | Championship |
| 63 | Sentinel |

A set bit picks the first team. A clear bit picks the second team. Teams stay in bracket order regardless of seed. After the first round, the first team comes from the earlier feeder game. For example, bit 32 chooses between the winner of game 0 (set) and the winner of game 1 (clear).

- `0x8000000000000001` picks the first team in game 0 only.
- `0xc000000000000000` picks the first team in the championship only.
- `0x9cdd5503fde9adfd` encodes the completed 2026 men's tournament. Michigan beat UConn in the final.

Solidity, Rust and TypeScript tests read [the same cases](../data/test-vectors/bracket-vectors.json). Reversing the 63 game bits preserves the sentinel, so format checks and self-scoring alone cannot detect a reversal. Only the V1 migration should reverse existing values.

### Team ordering

Use the order of `regions` in the tournament file, then the following seed order within each region.

```
[1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15]
```

The [2026 fixture](../data/2026/men/tournament.json) pairs East with South and West with Midwest. Use `cargo run --bin compute-results -- --year 2026` to reproduce the results from the NCAA API. The command requires 63 final games and checks the advancing teams against their feeders before printing a value for `submitResults`.

## Scoring (from jimpo's ByteBracket)

```
Round     | Games | Points/correct | Max points
----------|-------|---------------|----------
Round 64  |  32   |      1        |    32
Round 32  |  16   |      2        |    32
Sweet 16  |   8   |      4        |    32
Elite 8   |   4   |      8        |    32
Final Four|   2   |     16        |    32
Champion  |   1   |     32        |    32
----------|-------|---------------|----------
Total     |  63   |               |   192
```

Each correct winning team earns points. If a team is eliminated, every later pick for that team loses its points. An incorrect pick for its opponent has no effect.

## Contract Lifecycle

```
1. DEPLOYMENT (owner)
   - Set submission deadline, entry fee (1 ETH), tournament data hash

2. SUBMISSION PHASE (before deadline)
   - Users submit shielded brackets (sbytes8) with 1 ETH
   - Users can update brackets (no additional fee)
   - Brackets are hidden (shielded type)
   - Events emitted: BracketSubmitted(address)

3. TOURNAMENT PHASE (after deadline, before results)
   - Submissions closed
   - All brackets now readable by anyone (getBracket access control relaxes)

4. SCORING PHASE (after owner posts results)
   - Owner calls submitResults(bytes8)
   - Anyone can call scoreBracket(address) to score individual brackets

5. PAYOUT (after all brackets scored)
   - Contract validates ALL entries scored
   - Winners (highest score) call collectWinnings()
   - Prize = total pool / number of winners

6. NO-CONTEST (28 days after results, not all scored)
   - Each entrant can call collectEntryFee() for refund
```

## Shielded Type Usage

- `sbytes8` for bracket storage: hidden until deadline
- `getBracket()` access control:
  - Before deadline: `msg.sender == account` (requires signed read via `walletClient.readContract()`)
  - After deadline: anyone can read — user client should use `.treadContract()` since data is public
- Submissions use shielded writes (`walletClient.writeContract()`), NOT transparent writes

## Client Architecture

Three access levels:
1. **Public** — no wallet, no signed reads, no writes. Always uses `.treadContract()`. Can read entry count and view brackets/results after deadline.
2. **User** — wallet connected. Can submit/update bracket (shielded write), view own bracket before deadline (signed read), view anyone's bracket after deadline (transparent read), score brackets after results posted.
3. **Owner** — same as user, plus can post results.

## Bracket Decode Formats

The TypeScript function `decodeBracket` accepts a bracket hex value and 64 team names. It returns each game's winner, the champion and runner-up, and the winners of each named round. For the 2026 results, these fields include the following values.

```json
{
  "champion": "Michigan",
  "runnerUp": "UConn",
  "finalFour": ["UConn", "Michigan"],
  "eliteEight": ["UConn", "Illinois", "Arizona", "Michigan"]
}
```

Use `getFinalFourSummary` to get both semifinal matchups. The four participants are the winners of the Elite Eight. The helper `formatBracketLines` lists all 64 teams by the round reached, starting with the champion.

## Tournament Data File (`data/2026/men/tournament.json`)

This single JSON file is the source of truth for all tournament configuration. It extends jimpo's original format (`name`, `teams: [{name}]`, `regions`) with additional fields for clarity:

```json
{
  "name": "NCAA Men's Basketball 2026",
  "regions": ["East", "South", "West", "Midwest"],
  "teams": [
    {"name": "Duke", "seed": 1, "region": "East", "abbrev": "DUKE"},
    ...
  ]
}
```

The client and simulator use `region` and `seed` to place each team. `abbrev` affects only its displayed name. The contract receives the packed game outcomes.

## Local Development: Populate Script

The populate script (`packages/localdev/src/populate.ts`) automates local development setup by deploying the MarchMadness contract to a sanvil node and optionally populating it with brackets, results, and scores.

### Phases

| Phase | What it does | Good for |
|-------|-------------|----------|
| `pre-submission` (default) | Deploy with future deadline (1h). No brackets. | Testing bracket picker UI, submission flow |
| `post-submission` | Deploy, submit brackets from 10 anvil accounts, fast-forward past deadline, post results (chalky bracket), score first 3 brackets | Testing bracket viewing, scoring UI, leaderboard. Remaining brackets left unscored for manual testing |
| `post-grading` | Full lifecycle: deploy, submit, score ALL brackets, fast-forward past 7-day scoring window | Testing payout collection, final leaderboard, `collectWinnings()` |

### Usage

```bash
bun run --filter @march-madness/localdev populate                              # pre-submission (default)
bun run --filter @march-madness/localdev populate -- --phase post-submission    # brackets + results
bun run --filter @march-madness/localdev populate -- --phase post-grading      # full lifecycle
bun run --filter @march-madness/localdev populate -- --rpc-url http://host:port
```

### Environment Variables

All env vars live in a single `.env` file at the repo root (see `.env.example`).

**Populate script (local dev):**

| Variable | Description | Default |
|----------|------------|---------|
| `CONTRACT_ADDRESS` | Use existing contract (skip deploy) | — |
| `RPC_URL` | RPC endpoint (overridden by `--rpc-url`) | `http://localhost:8545` |
| `DEADLINE_OFFSET` | Deadline offset in seconds | `3600` (pre-submission) |

**Deployment + Frontend (VITE_ vars are shared):**

| Variable | Description | Default |
|----------|------------|---------|
| `DEPLOYER_PRIVATE_KEY` | Private key for signing deploy tx | — (required for testnet) |
| `VITE_PRIVY_APP_ID` | Privy app ID | `"placeholder-app-id"` |
| `VITE_CONTRACT_ADDRESS` | CLI override (populate injects for local dev, or pass manually) | `data/deployments.json` by year + chain ID |
| `VITE_CHAIN_ID` | Chain ID for wallet config | sanvil chain ID |
| `VITE_RPC_URL` | RPC URL — used by frontend and `bun deploy:testnet` | — |

### Test Accounts

The script uses sanvil's pre-funded accounts from `data/anvil-accounts.json`. Account 0 is the deployer/owner; accounts 1-10 are players. In `post-submission` phase, player 3 (index 2) always gets the "chalky" bracket (all higher seeds win) which matches the results — guaranteeing a perfect score of 192.

## Integration Tests

The integration test suite (`packages/localdev/test/integration.test.ts`) validates the full contract lifecycle against a live sanvil node using the `@march-madness/client` library:

1. Contract deployment (via sforge or direct)
2. Bracket submission and update
3. Deadline enforcement (fast-forward via `evm_increaseTime`)
4. Results posting and bracket scoring
5. Winner determination and payout collection

```bash
bun run --filter @march-madness/localdev test
```

Tests require sanvil running on `localhost:8545`.
