import { sanvil, seismicTestnetGcp2 } from "seismic-viem";
import { createPublicClient, http, type PublicClient } from "viem";

import { createConfig } from "@privy-io/wagmi";
import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient();

const parseChainId = (): number => {
  const chainId = import.meta.env.VITE_CHAIN_ID;
  if (!chainId) {
    // Default to sanvil for local dev
    return sanvil.id;
  }
  return parseInt(chainId);
};

const seismicTestnet = seismicTestnetGcp2;

const CHAIN_ID = parseChainId();
const ENABLED_CHAINS = [sanvil, seismicTestnet];
export const CHAINS = ENABLED_CHAINS.filter(({ id }) => id === CHAIN_ID);

// Fallback to sanvil if no chain matched
export const APP_CHAINS = CHAINS.length > 0 ? CHAINS : [sanvil];
export const REQUIRED_CHAIN = APP_CHAINS[0];

export const config = createConfig({
  // @ts-expect-error: privy wagmi typing mismatch
  chains: APP_CHAINS,
  transports: {
    [sanvil.id]: http(import.meta.env.VITE_RPC_URL || undefined),
    [seismicTestnet.id]: http(import.meta.env.VITE_RPC_URL),
  },
  ssr: false,
});

// Public reads are available even without an extension or a Privy app ID.
// Legacy Seismic transaction formatters expect ECDSA r/s/yParity fields.
// PQ transactions omit them, including in receipt replacement checks.
const { formatters: _legacyFormatters, ...publicChain } = REQUIRED_CHAIN;
export const publicClient: PublicClient = createPublicClient({
  chain: publicChain,
  transport: http(import.meta.env.VITE_RPC_URL || undefined),
});
