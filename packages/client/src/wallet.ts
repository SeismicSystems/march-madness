// The legacy client encrypts calldata in the app. Seismic Wallet accepts
// plaintext over its injected provider and encrypts/signs inside the extension.
import {
  getPlaintextCalldata,
  getShieldedContract,
  remapSeismicAbiInputs,
  type ShieldedContract,
  type ShieldedWalletClient,
} from "seismic-viem";
import {
  decodeFunctionResult,
  encodeFunctionData,
  isHash,
  isHex,
  numberToHex,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Transport,
} from "viem";
import type { ReadOptions, WriteOptions } from "./client.ts";

export interface NativeWallet {
  account: { address: Address };
  chainId: number;
  provider: {
    request(args: { method: string; params?: unknown }): Promise<unknown>;
  };
}

export type GameWallet = NativeWallet | ShieldedWalletClient;

type Actions<T extends Abi> = ShieldedContract<
  Transport,
  Address,
  T,
  Chain,
  Account
>;
type WalletContract<T extends Abi> = Pick<
  Actions<T>,
  keyof Actions<T> & ("read" | "write" | "twrite")
>;

/** Both game contracts have unique function names. Build only the actions
 * used by the two user clients, with the same argument conventions as viem. */
export function getWalletContract<T extends Abi>(
  abi: T,
  address: Address,
  client: GameWallet,
): WalletContract<T> {
  if (!("provider" in client)) {
    return getShieldedContract({ abi, address, client }) as WalletContract<T>;
  }

  const { provider, account, chainId } = client;
  const tx = {
    from: account.address,
    to: address,
    chainId: numberToHex(chainId),
  };
  const read: Record<string, unknown> = {};
  const write: Record<string, unknown> = {};
  const twrite: Record<string, unknown> = {};

  for (const fn of abi) {
    if (fn.type !== "function") continue;
    const abi = [fn];
    const functionName = fn.name;
    if (fn.stateMutability === "view" || fn.stateMutability === "pure") {
      read[functionName] = async (args: unknown[], opts: ReadOptions = {}) => {
        const data = encodeFunctionData({ abi, functionName, args });
        const blockTag =
          opts.blockNumber == null ? "latest" : numberToHex(opts.blockNumber);
        const result = await provider.request({
          method: "seismic_call",
          params: [{ ...tx, data, abi, blockTag }],
        });
        if (!isHex(result))
          throw new Error("Invalid Seismic Wallet read result");
        return decodeFunctionResult({ abi, functionName, data: result });
      };
      continue;
    }

    // Never offer a transparent route for sbytes8 brackets or sbytes12 passwords.
    const shielded = remapSeismicAbiInputs(fn).inputs.some(
      (input, i) => input.type !== fn.inputs[i].type,
    );
    const actions = shielded ? write : twrite;
    actions[functionName] = async (
      first: unknown[] | WriteOptions = [],
      options: WriteOptions & { value?: bigint } = {},
    ) => {
      const args = Array.isArray(first) ? first : [];
      const { gas, gasPrice, nonce, value } = Array.isArray(first)
        ? options
        : { ...options, ...first };
      // Keep the original sbytes selector while ABI-encoding the bytes value.
      const data = getPlaintextCalldata({
        abi,
        address,
        functionName,
        args,
        chain: undefined,
      });
      const hash = await provider.request({
        method: "eth_sendTransaction",
        params: [
          {
            ...tx,
            data,
            seismic: { shielded, abi },
            ...(value != null && { value: numberToHex(value) }),
            ...(gas != null && { gas: numberToHex(gas) }),
            ...(gasPrice != null && { gasPrice: numberToHex(gasPrice) }),
            ...(nonce != null && { nonce: numberToHex(nonce) }),
          },
        ],
      });
      if (typeof hash !== "string" || !isHash(hash))
        throw new Error("Invalid Seismic Wallet transaction hash");
      return hash;
    };
  }
  return { read, write, twrite } as unknown as WalletContract<T>;
}
