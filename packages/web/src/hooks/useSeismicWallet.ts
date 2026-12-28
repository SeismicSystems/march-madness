import { useCallback, useEffect, useRef, useState } from "react";
import type { NativeWallet } from "@march-madness/client";
import { REQUIRED_CHAIN } from "../lib/config";
import { connectSeismicWallet, discoverSeismicWallet, type SeismicProvider } from "../lib/seismicWallet";

const SESSION = "mm-seismic-wallet";

export function useSeismicWallet() {
  const [wallet, setWallet] = useState<NativeWallet | null>(null);
  const [pending, setPending] = useState(() => sessionStorage.getItem(SESSION) === "1");
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef(0);

  const disconnect = useCallback(() => {
    attempt.current++;
    setWallet(null);
    setPending(false);
    sessionStorage.removeItem(SESSION);
  }, []);

  const connect = useCallback(async (interactive: boolean) => {
    const current = ++attempt.current;
    setError(null);
    setPending(true);
    try {
      const provider = await discoverSeismicWallet();
      const next = await connectSeismicWallet(provider, REQUIRED_CHAIN.id, interactive);
      if (attempt.current !== current) return;
      sessionStorage.setItem(SESSION, "1");
      setWallet(next);
    } catch (e) {
      if (attempt.current !== current) return;
      disconnect();
      if (interactive) setError(e instanceof Error ? e.message : "Could not connect to Seismic Wallet.");
    } finally {
      if (attempt.current === current) setPending(false);
    }
  }, [disconnect]);

  useEffect(() => {
    if (sessionStorage.getItem(SESSION)) void connect(false);
    return () => { attempt.current++; };
  }, [connect]);

  useEffect(() => {
    if (!wallet) return;
    const provider = wallet.provider as SeismicProvider;
    const refresh = () => {
      setWallet(null);
      void connect(false);
    };
    provider.on("accountsChanged", refresh);
    provider.on("chainChanged", refresh);
    provider.on("disconnect", disconnect);
    provider.lifetime?.addEventListener("abort", disconnect);
    return () => {
      provider.removeListener("accountsChanged", refresh);
      provider.removeListener("chainChanged", refresh);
      provider.removeListener("disconnect", disconnect);
      provider.lifetime?.removeEventListener("abort", disconnect);
    };
  }, [wallet, connect, disconnect]);

  const logout = () => {
    disconnect();
    void wallet?.provider.request({
      method: "wallet_revokePermissions",
      params: [{ eth_accounts: {}, seismic_call: {} }],
    }).catch(() => setError("Disconnected locally. Revoke site permissions in Seismic Wallet."));
  };
  return { wallet, pending, error, connect, logout, clearError: () => setError(null) };
}
