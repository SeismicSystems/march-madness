//! Compute tournament results bytes8 from the NCAA bracket API.
//!
//! Fetches the completed bracket from the NCAA API, determines all 63 game
//! outcomes, and encodes them into the bytes8 format used by the MarchMadness
//! contract's `submitResults(bytes8)` function.
//!
//! The output hex can be piped directly into `cast send`.

use std::collections::HashMap;

use clap::Parser;
use eyre::{Context, Result, ensure};
use ncaa_api::{BracketGame, BracketTeam, Championship, NcaaClient};
use seismic_march_madness::scoring::{encode_picks, score_bracket};
use tracing::info;

fn current_year() -> i32 {
    chrono::Utc::now().date_naive().year()
}

use chrono::Datelike;

#[derive(Parser)]
#[command(about = "Compute tournament results bytes8 from the NCAA bracket API")]
struct Args {
    /// Tournament year (defaults to current year).
    #[arg(long, default_value_t = current_year())]
    year: i32,

    /// Fetch the women's tournament bracket instead of men's.
    #[arg(long)]
    women: bool,

    /// NCAA division number.
    #[arg(long, default_value = "1")]
    division: u32,

    /// Max requests per second to the NCAA API.
    #[arg(long, default_value = "1.0")]
    requests_per_sec: f64,

    /// Print detailed per-game breakdown.
    #[arg(long)]
    verbose: bool,

    /// Verify by scoring against a known bracket hex (e.g. all-chalk).
    #[arg(long)]
    verify_against: Option<String>,
}

impl Args {
    fn sport_url(&self) -> &'static str {
        if self.women {
            "basketball-women"
        } else {
            "basketball-men"
        }
    }
}

/// Round name for display.
fn round_name(game_index: u8) -> &'static str {
    match game_index {
        0..=31 => "R64",
        32..=47 => "R32",
        48..=55 => "S16",
        56..=59 => "E8",
        60..=61 => "F4",
        62 => "Championship",
        _ => "???",
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .with_target(false)
        .init();

    let args = Args::parse();
    let sport = args.sport_url();

    let client = NcaaClient::new(args.requests_per_sec).wrap_err("failed to create NCAA client")?;

    info!(
        "fetching bracket for {sport} d{} {}",
        args.division, args.year
    );
    let champ = ncaa_api::fetch_bracket(&client, sport, args.division, args.year)
        .await
        .wrap_err("failed to fetch bracket")?;

    let (results_hex, results_u64) = compute_results(&champ, &args)?;

    // Verification against a known bracket.
    if let Some(ref verify_hex) = args.verify_against {
        let bracket = seismic_march_madness::scoring::parse_bracket_hex(verify_hex)
            .ok_or_else(|| eyre::eyre!("invalid bracket hex: {verify_hex}"))?;
        let score = score_bracket(bracket, results_u64);
        eprintln!("\nVerification: score({verify_hex}, {results_hex}) = {score}/192");
    }

    // Keep stdout machine-readable and emit nothing on error.
    println!("{results_hex}");
    Ok(())
}

/// The top team defines the first round. In later rounds, team1
/// is always the winner of the first feeder, even if the API swaps sides.
fn winner_and_pick<'a>(
    game: &'a BracketGame,
    feeders: Option<[&str; 2]>,
) -> Result<(&'a BracketTeam, bool)> {
    let bid = game.bracket_position_id;
    ensure!(
        game.game_state == "F" || game.game_state.eq_ignore_ascii_case("final"),
        "game {bid} is not final"
    );
    let [a, b] = game.teams.as_slice() else {
        eyre::bail!("game {bid} must have two teams");
    };
    ensure!(
        a.is_winner != b.is_winner,
        "game {bid} must have exactly one winner"
    );
    ensure!(
        !a.seoname.is_empty() && !b.seoname.is_empty() && a.seoname != b.seoname,
        "game {bid} needs two distinct team IDs"
    );
    let winner = if a.is_winner { a } else { b };
    let first_won = if let Some([first, second]) = feeders {
        ensure!(
            (a.seoname == first && b.seoname == second)
                || (a.seoname == second && b.seoname == first),
            "game {bid} teams do not match their feeder winners"
        );
        winner.seoname == first
    } else {
        ensure!(
            a.is_top != b.is_top,
            "game {bid} has ambiguous bracket positions"
        );
        winner.is_top
    };
    Ok((winner, first_won))
}

/// Compute results bytes8 from a completed NCAA bracket.
///
/// Returns (hex_string, u64_bits).
fn compute_results(champ: &Championship, args: &Args) -> Result<(String, u64)> {
    // 1. Determine region order (same logic as fetch-bracket).
    let region_order = champ
        .bracket_region_order()
        .map_err(|e| eyre::eyre!("{e}"))?;

    let region_names: Vec<String> = region_order
        .iter()
        .map(|sid| {
            champ
                .region_for_section(*sid)
                .map(|r| r.name())
                .unwrap_or_else(|| format!("Section {sid}"))
        })
        .collect();

    // 2. Collect R64 bracket_position_ids in game_index order.
    let mut r64_bracket_ids: Vec<u32> = Vec::with_capacity(32);
    for section_id in &region_order {
        let r64_games = champ.r64_games(*section_id);
        ensure!(
            r64_games.len() == 8,
            "expected 8 R64 games for section {section_id}, got {}",
            r64_games.len()
        );
        for game in &r64_games {
            r64_bracket_ids.push(game.bracket_position_id);
        }
    }

    // 3. Build bracket_ids for all 63 games (same algorithm as fetch-bracket).
    let games_by_bid: HashMap<u32, &BracketGame> = champ
        .games
        .iter()
        .map(|g| (g.bracket_position_id, g))
        .collect();

    let mut bracket_ids: Vec<u32> = r64_bracket_ids.clone();
    let mut prev_round_ids = r64_bracket_ids;
    while prev_round_ids.len() > 1 {
        let next_round_ids: Vec<u32> = prev_round_ids
            .chunks(2)
            .map(|pair| {
                let bid = pair[0];
                let game = games_by_bid
                    .get(&bid)
                    .ok_or_else(|| eyre::eyre!("bracket game {bid} not found"))?;
                game.victor_bracket_position_id
                    .ok_or_else(|| eyre::eyre!("game {bid} has no victorBracketPositionId"))
            })
            .collect::<Result<_>>()?;
        bracket_ids.extend_from_slice(&next_round_ids);
        prev_round_ids = next_round_ids;
    }
    ensure!(
        bracket_ids.len() == 63,
        "expected 63 bracket IDs, got {}",
        bracket_ids.len()
    );

    // A missing result cannot be represented by a zero bit. Zero means team2 won.
    let mut picks = Vec::with_capacity(63);
    let mut winners: Vec<&str> = Vec::with_capacity(63);
    for (game_index, &bid) in bracket_ids.iter().enumerate() {
        let game = games_by_bid.get(&bid).ok_or_else(|| {
            eyre::eyre!("bracket game {bid} not found for game_index {game_index}")
        })?;
        // Game 32 consumes winners 0 and 1, through game 62 consuming 60 and 61.
        let feeders = game_index
            .checked_sub(32)
            .map(|offset| [winners[2 * offset], winners[2 * offset + 1]]);
        let (winner, team1_won) = winner_and_pick(game, feeders)?;
        picks.push(team1_won);
        winners.push(&winner.seoname);

        if args.verbose {
            let round = round_name(game_index as u8);
            let region_idx = match game_index {
                0..=7 => Some(0),
                8..=15 => Some(1),
                16..=23 => Some(2),
                24..=31 => Some(3),
                _ => None,
            };
            let region_label = region_idx.map(|i| region_names[i].as_str()).unwrap_or("");

            let loser: Option<&ncaa_api::BracketTeam> =
                game.teams.iter().find(|t| t.seed.is_some() && !t.is_winner);

            eprintln!(
                "  game {:>2} [{:<12}] {:<5} {:>2} {:<20} def. {:>2} {:<20}  (bit={}, team1_won={})",
                game_index,
                round,
                region_label,
                winner.seed.unwrap_or(0),
                winner.name_short,
                loser.and_then(|t| t.seed).unwrap_or(0),
                loser.map(|t| t.name_short.as_str()).unwrap_or("?"),
                if team1_won { 1 } else { 0 },
                team1_won,
            );
        }
    }

    let results = encode_picks(&picks);
    let hex = format!("0x{results:016x}");
    eprintln!("63/63 games decided");

    for gi in [60u8, 61, 62] {
        eprintln!("  {}: {}", round_name(gi), winners[gi as usize]);
    }

    Ok((hex, results))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_game() -> BracketGame {
        serde_json::from_value(serde_json::json!({
            "bracketPositionId": 301, "sectionId": 1, "gameState": "F",
            "teams": [
                {"seoname": "duke", "isTop": true, "isWinner": true},
                {"seoname": "tcu", "isTop": false, "isWinner": false}
            ]
        }))
        .unwrap()
    }

    #[test]
    fn first_round_uses_bracket_side_and_later_rounds_follow_feeders() {
        let game = sample_game();
        assert!(winner_and_pick(&game, None).unwrap().1);
        assert!(!winner_and_pick(&game, Some(["tcu", "duke"])).unwrap().1);
        assert!(winner_and_pick(&game, Some(["tcu", "siena"])).is_err());
    }

    #[test]
    fn incomplete_and_ambiguous_games_cannot_be_encoded() {
        let mut game = sample_game();
        game.game_state = "I".into();
        assert!(winner_and_pick(&game, None).is_err());
        game.game_state = "F".into();
        game.teams[0].is_winner = false;
        assert!(winner_and_pick(&game, None).is_err());
        game.teams[0].is_winner = true;
        game.teams[1].is_winner = true;
        assert!(winner_and_pick(&game, None).is_err());
    }
}
