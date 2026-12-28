import React, { useEffect, useRef } from "react";
import { ShieldedWalletProvider, useShieldedWallet } from "seismic-react";
import { http } from "viem";

import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { WagmiProvider, useSetActiveWallet } from "@privy-io/wagmi";
import { QueryClientProvider } from "@tanstack/react-query";
import { useDisconnect } from "wagmi";

import { debugLog, useDebugValueChanges } from "../hooks/useDebugValueChanges";
import { usePrivyWalletSelection } from "../hooks/usePrivyWalletSelection";
import { useRequiredChain } from "../hooks/useRequiredChain";
import { APP_CHAINS, REQUIRED_CHAIN, config, queryClient } from "./config";
import { WalletProvider } from "./wallet";

export const Providers: React.FC<React.PropsWithChildren> = ({ children }) => {
  const appId = import.meta.env.VITE_PRIVY_APP_ID?.trim();
  if (!appId) {
    return (
      <QueryClientProvider client={queryClient}>
        <WalletProvider>{children}</WalletProvider>
      </QueryClientProvider>
    );
  }
  const publicTransport = http(import.meta.env.VITE_RPC_URL || undefined);

  return (
    <PrivyProvider
      appId={appId}
      config={{
        supportedChains: APP_CHAINS,
        defaultChain: REQUIRED_CHAIN,
        loginMethods: [
          "wallet",
          "email",
          "google",
          "twitter",
          "discord",
          "github",
          "passkey",
        ],
        embeddedWallets: {
          ethereum: {
            createOnLogin: "all-users",
          },
        },
        appearance: {
          theme: "dark",
          accentColor: "#825A6D",
        },
      }}
    >
      <QueryClientProvider client={queryClient}>
        <PrivyBackedWagmiProvider publicTransport={publicTransport}>
          {children}
        </PrivyBackedWagmiProvider>
      </QueryClientProvider>
    </PrivyProvider>
  );
};

function PrivyBackedWagmiProvider({
  children,
  publicTransport,
}: React.PropsWithChildren<{
  publicTransport: ReturnType<typeof http>;
}>) {
  return (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <PrivyWalletSync />
      <ShieldedWalletProvider
        config={config}
        options={{ publicChain: REQUIRED_CHAIN, publicTransport }}
      >
        <LegacySession>{children}</LegacySession>
      </ShieldedWalletProvider>
    </WagmiProvider>
  );
}

function PrivyWalletSync() {
  const { authenticated, preferredWallet, privyReady, user, walletsReady } =
    usePrivyWalletSelection();
  const { setActiveWallet } = useSetActiveWallet();
  const { disconnect } = useDisconnect();
  const lastSyncRef = useRef<string | null>(null);

  useDebugValueChanges("PrivyWalletSync", {
    authenticated,
    privyReady,
    walletsReady,
    hasUser: !!user,
    preferredWalletAddress: preferredWallet?.address?.toLowerCase() ?? null,
    preferredWalletChainId: preferredWallet?.chainId ?? null,
    lastSyncKey: lastSyncRef.current,
  });

  useEffect(() => {
    if (!privyReady || !walletsReady) return;

    if (!authenticated || !user) {
      if (lastSyncRef.current === "disconnected") return;
      lastSyncRef.current = "disconnected";
      debugLog("PrivyWalletSync disconnect");
      disconnect();
      return;
    }

    if (!preferredWallet) {
      lastSyncRef.current = null;
      return;
    }

    const syncKey = `${preferredWallet.address.toLowerCase()}:${
      preferredWallet.chainId ?? "unknown"
    }`;
    if (lastSyncRef.current === syncKey) return;
    lastSyncRef.current = syncKey;
    debugLog("PrivyWalletSync setActiveWallet", {
      address: preferredWallet.address.toLowerCase(),
      chainId: preferredWallet.chainId ?? null,
    });

    void setActiveWallet(preferredWallet).catch(() => {
      lastSyncRef.current = null;
    });
  }, [
    authenticated,
    disconnect,
    preferredWallet,
    privyReady,
    setActiveWallet,
    user,
    walletsReady,
  ]);

  return null;
}

function LegacySession({ children }: React.PropsWithChildren) {
  const { login, logout } = usePrivy();
  const { authenticated, preferredWalletAddress, privyReady, walletsReady } =
    usePrivyWalletSelection();
  const { walletClient, loaded, error } = useShieldedWallet();
  const chain = useRequiredChain();
  // During wallet changes the previous signer can outlive the active account.
  const matches =
    walletClient?.account.address.toLowerCase() === preferredWalletAddress;
  return (
    <WalletProvider
      legacy={{
        login,
        logout,
        authenticated,
        ready:
          privyReady && (!authenticated || (walletsReady && matches && loaded)),
        walletClient:
          matches && !chain.requiresChainSwitch ? walletClient : null,
        address: preferredWalletAddress,
        chain,
        error,
      }}
    >
      {children}
    </WalletProvider>
  );
}
