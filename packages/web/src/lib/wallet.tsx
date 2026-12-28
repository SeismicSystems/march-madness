import {
  createContext,
  useContext,
  useState,
  type PropsWithChildren,
} from "react";
import {
  Dialog,
  DialogBackdrop,
  DialogPanel,
  DialogTitle,
} from "@headlessui/react";
import type { GameWallet } from "@march-madness/client";
import { useSeismicWallet } from "../hooks/useSeismicWallet";
import type { useRequiredChain } from "../hooks/useRequiredChain";
import { publicClient, REQUIRED_CHAIN } from "./config";

type LegacySession = {
  authenticated: boolean;
  ready: boolean;
  walletClient: GameWallet | null;
  address: string | null;
  login: () => void;
  logout: () => void;
  chain: ReturnType<typeof useRequiredChain>;
  error: string | null;
};

type WalletSession = Omit<LegacySession, "chain"> & {
  publicClient: typeof publicClient;
  chain: Pick<
    LegacySession["chain"],
    | "requiresChainSwitch"
    | "requiredChain"
    | "switchChainError"
    | "isSwitchingChain"
    | "switchToRequiredChain"
  >;
};

const WalletContext = createContext<WalletSession | null>(null);

export function useWallet() {
  const session = useContext(WalletContext);
  if (!session) throw new Error("Missing WalletProvider");
  return session;
}

export function WalletProvider({
  children,
  legacy,
}: PropsWithChildren<{ legacy?: LegacySession }>) {
  const native = useSeismicWallet();
  const [choosing, setChoosing] = useState(false);
  const activeLegacy =
    !native.wallet && !native.pending && legacy?.authenticated ? legacy : null;
  const walletClient = native.wallet ?? activeLegacy?.walletClient ?? null;
  const connect = () => {
    if (native.pending) return;
    setChoosing(false);
    void native.connect(true);
  };
  const close = () => {
    setChoosing(false);
    native.clearError();
  };

  return (
    <WalletContext.Provider
      value={{
        walletClient,
        publicClient,
        address: walletClient?.account.address ?? activeLegacy?.address ?? null,
        authenticated: !!(native.wallet || activeLegacy),
        ready: !native.pending && (activeLegacy?.ready ?? true),
        login: legacy ? () => setChoosing(true) : connect,
        logout: activeLegacy?.logout ?? native.logout,
        error: activeLegacy?.error ?? null,
        chain: activeLegacy?.chain ?? {
          requiresChainSwitch: false,
          requiredChain: REQUIRED_CHAIN,
          switchChainError: null,
          isSwitchingChain: false,
          switchToRequiredChain: async () => false,
        },
      }}
    >
      {children}
      <Dialog
        open={choosing || !!native.error}
        onClose={close}
        className="relative z-50"
      >
        <DialogBackdrop className="fixed inset-0 bg-black/60" />
        <div className="fixed inset-0 flex items-center justify-center p-4">
          <DialogPanel className="w-full max-w-sm rounded-xl bg-bg-secondary border border-border p-6 shadow-xl">
            <DialogTitle className="font-semibold text-text-primary">
              Connect your wallet
            </DialogTitle>
            {native.error && (
              <p role="alert" className="mt-3 text-sm text-danger">
                {native.error}
              </p>
            )}
            <button
              type="button"
              onClick={connect}
              data-autofocus
              className="mt-5 w-full px-4 py-3 rounded-lg bg-accent text-white hover:bg-accent-hover font-semibold"
            >
              Connect Seismic Wallet
            </button>
            {legacy && (
              <button
                type="button"
                disabled={!legacy.ready}
                onClick={() => {
                  close();
                  legacy.login();
                }}
                className="mt-3 w-full px-4 py-2 text-sm rounded-lg border border-border text-text-secondary hover:bg-bg-hover disabled:opacity-50"
              >
                Use Privy for a legacy ECDSA wallet
              </button>
            )}
            <button
              type="button"
              onClick={close}
              className="mt-3 w-full py-2 text-sm text-text-muted hover:text-text-primary"
            >
              Cancel
            </button>
          </DialogPanel>
        </div>
      </Dialog>
    </WalletContext.Provider>
  );
}
