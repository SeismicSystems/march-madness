import { getAddress, isAddress, numberToHex, type EIP1193Provider } from "viem";

export type SeismicProvider = EIP1193Provider & { lifetime?: AbortSignal };

function live(provider?: SeismicProvider): provider is SeismicProvider {
  return (
    !!provider &&
    typeof provider.request === "function" &&
    typeof provider.on === "function" &&
    typeof provider.removeListener === "function" &&
    !provider.lifetime?.aborted
  );
}

// Only select Seismic Wallet. Another injected wallet may forward plaintext
// calldata to a public RPC even if it accepts custom transaction fields.
export function discoverSeismicWallet(): Promise<SeismicProvider> {
  return new Promise((resolve, reject) => {
    const finish = (provider: SeismicProvider) => {
      clearTimeout(timer);
      window.removeEventListener("eip6963:announceProvider", announce);
      resolve(provider);
    };
    const announce = (event: Event) => {
      const { info, provider } = (event as CustomEvent).detail ?? {};
      if (info?.rdns === "systems.seismic.wallet" && live(provider))
        finish(provider);
    };
    const timer = setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", announce);
      reject(
        new Error(
          "Enable the Seismic Wallet browser extension, then try again. The preview tab can’t connect to this site.",
        ),
      );
    }, 750);
    window.addEventListener("eip6963:announceProvider", announce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const injected = (window as Window & { seismic?: SeismicProvider }).seismic;
    if (live(injected)) finish(injected);
  });
}

export async function connectSeismicWallet(
  provider: SeismicProvider,
  chainId: number,
  interactive: boolean,
) {
  const hex = numberToHex(chainId);
  const selectedChain = async () =>
    Number(await provider.request({ method: "eth_chainId" }));
  if (interactive) {
    await provider.request({ method: "eth_requestAccounts" });
    if ((await selectedChain()) !== chainId) {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: hex }],
      });
    }
  }

  const [address] = await provider.request({ method: "eth_accounts" });
  if (!address || !isAddress(address))
    throw new Error("Select an account in Seismic Wallet.");
  if ((await selectedChain()) !== chainId)
    throw new Error(`Select chain ${chainId} in Seismic Wallet.`);

  const capabilities = await provider.request({
    method: "wallet_getCapabilities",
    params: [address],
  });
  const capability = capabilities?.[hex]?.seismic;
  if (
    capability?.version !== "1" ||
    capability.shieldedTransactions !== true ||
    capability.signedReads !== true
  ) {
    throw new Error(
      "This network needs Seismic Wallet with shielded transactions and signed reads.",
    );
  }
  return { account: { address: getAddress(address) }, chainId, provider };
}
