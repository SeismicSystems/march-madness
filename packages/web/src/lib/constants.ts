import { type Address } from "viem";
import { sanvil } from "seismic-viem";
import deployments from "@data/deployments.json";

export const LOCAL_DEV = import.meta.env.DEV && import.meta.env.VITE_MM_LOCAL === "1";
export const SEASON = "2027";

// The checked-in addresses belong to the previous testnet contest.
// Local deployments supply all three addresses through Vite.
const CHAIN_ID = import.meta.env.VITE_CHAIN_ID ?? String(sanvil.id);

type DeploymentEntry = {
  marchMadness: Address;
  bracketGroups: Address;
  bracketMirror: Address;
  v2?: {
    marchMadness: Address;
    bracketGroups: Address;
  };
};
const bySeason = deployments as Record<string, Record<string, DeploymentEntry>>;
const archivedDeployment = bySeason["2026"]?.[CHAIN_ID];
const chainDeployment = bySeason[SEASON]?.[CHAIN_ID] ?? archivedDeployment;

/** VITE_CONTRACT_ADDRESS overrides deployments.json (populate injects this for local dev) */
export const CONTRACT_ADDRESS: Address =
  (import.meta.env.VITE_CONTRACT_ADDRESS as Address | undefined) ??
  chainDeployment?.v2?.marchMadness ??
  chainDeployment?.marchMadness ??
  (() => {
    throw new Error(`No deployment found for chain=${CHAIN_ID}`);
  })();

// Only the archived testnet contracts used EST instead of EDT at deployment.
// Applying that correction locally would lock an hour-long test immediately.
export const IS_ARCHIVED = [
  archivedDeployment?.marchMadness,
  archivedDeployment?.v2?.marchMadness,
].some((address) => address?.toLowerCase() === CONTRACT_ADDRESS.toLowerCase());

export const DEADLINE_DST_CORRECTION_SECONDS = IS_ARCHIVED ? 3600 : 0;
export const CONTEST_TITLE = IS_ARCHIVED
  ? "March Madness Archive"
  : `March Madness ${SEASON}`;

export const GROUPS_CONTRACT_ADDRESS: Address =
  (import.meta.env.VITE_GROUPS_CONTRACT_ADDRESS as Address | undefined) ??
  chainDeployment?.v2?.bracketGroups ??
  chainDeployment?.bracketGroups ??
  (() => {
    throw new Error(`No deployment found for chain=${CHAIN_ID}`);
  })();

export const MIRROR_CONTRACT_ADDRESS: Address =
  (import.meta.env.VITE_MIRROR_CONTRACT_ADDRESS as Address | undefined) ??
  chainDeployment?.bracketMirror ??
  (() => {
    throw new Error(`No deployment found for chain=${CHAIN_ID}`);
  })();

/** Seismic testnet faucet */
export const FAUCET_URL = "https://faucet.seismictest.net";

/** Seed order per region as defined in bracket encoding */
export const SEED_ORDER = [
  1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15,
];

/** Scoring window duration — must match MarchMadness.SCORING_DURATION */
export const SCORING_DURATION = 7n * 24n * 3600n; // 7 days in seconds

/** Results deadline — must match MarchMadness.RESULTS_DEADLINE */
export const RESULTS_DEADLINE = 90n * 24n * 3600n; // 90 days in seconds

/** Round names */
export const ROUND_NAMES = [
  "Round of 64",
  "Round of 32",
  "Sweet 16",
  "Elite 8",
  "Final Four",
  "Championship",
];
