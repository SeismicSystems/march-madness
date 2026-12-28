import { createContext, useContext, type PropsWithChildren } from "react";
import { useQuery } from "@tanstack/react-query";
import { useShieldedWallet } from "seismic-react";
import { sanvil } from "seismic-viem";

import { REQUIRED_CHAIN } from "../lib/config";

const Clock = createContext<bigint | null>(null);

/** One shared clock in Unix seconds for submissions, scoring and payouts. */
export function TournamentClock({ children }: PropsWithChildren) {
  const { publicClient } = useShieldedWallet();
  const local = REQUIRED_CHAIN.id === sanvil.id;
  const { data } = useQuery({
    queryKey: ["tournament-clock", REQUIRED_CHAIN.id],
    enabled: !local || !!publicClient,
    queryFn: async () => {
      if (!local) return BigInt(Math.floor(Date.now() / 1000));

      // The pending block follows sanvil time jumps and keeps ticking even
      // when no transactions are mined. The latest block can be hours old.
      return (await publicClient!.getBlock({ blockTag: "pending" })).timestamp;
    },
    refetchInterval: 1000,
  });

  return <Clock.Provider value={data ?? null}>{children}</Clock.Provider>;
}

export function useTournamentTime() {
  return useContext(Clock);
}
