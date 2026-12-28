import { execFileSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "fs";
import { resolve } from "path";
import {
  type Address,
  type Hex,
  type GetContractReturnType,
  createTestClient,
  http,
  publicActions,
  walletActions,
  getContract,
  keccak256,
  parseEther,
} from "viem";
import { foundry } from "viem/chains";
import {
  MarchMadnessAbi,
  BracketGroupsAbi,
  BracketMirrorAbi,
} from "@march-madness/client";

export const root = resolve(import.meta.dir, "../../../..");
export const rpc = "http://127.0.0.1:8545";
export const node = createTestClient({
  chain: foundry,
  mode: "anvil",
  pollingInterval: 300,
  cacheTime: 0,
  transport: http(rpc, {
    fetchOptions: { redirect: "error" },
    retryCount: 0,
    timeout: 4000,
  }),
})
  .extend(publicActions)
  .extend(walletActions);

// Like scripts/wallet dev, only accept wallet-compatible sanvil on loopback.
// Never load a deployer key or a testnet URL from the checkout.
export async function verifyNode() {
  try {
    const id = await node.getChainId();
    const version = await node.transport.request({
      method: "web3_clientVersion",
    });
    const key = await node.transport.request({
      method: "seismic_getTeePublicKey",
    });
    if (
      id !== 31337 ||
      typeof version !== "string" ||
      !/^s?anvil\//i.test(version) ||
      typeof key !== "string" ||
      !/^(0x)?[0-9a-f]{2368}$/i.test(key)
    )
      throw new Error();
    const probe = await node.transport.request({
      method: "eth_getTransactionByHash",
      params: ["0x" + "00".repeat(32), true],
    });
    if (probe !== null) throw new Error();
    const [owner] = await node.getAddresses();
    if (!owner) throw new Error();
    return owner;
  } catch {
    throw new Error(
      `Start scripts/wallet dev first. Expected PQ sanvil (31337) at ${rpc} with unlocked accounts.`,
    );
  }
}

export async function mined(hash: Hex) {
  const result = await node.waitForTransactionReceipt({
    hash,
    timeout: 30_000,
  });
  if (result.status !== "success") throw new Error(`Reverted: ${hash}`);
  return result;
}

type Name = "MarchMadness" | "BracketGroups" | "BracketMirror";
type RecordOnChain = {
  address: Address;
  hash: Hex;
  code: Hex;
  build: Hex;
  parent?: Address;
};
type Manifest = Partial<Record<Name, RecordOnChain>> & { rounds?: number };
const directory = resolve(root, ".mm-dev");
const file = resolve(directory, "deployment.json");

export function save(state: Manifest) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify(state, null, 2));
  renameSync(file + ".tmp", file);
}

export function buildContracts() {
  // No source hashes in Solidity metadata: comments alone don't change executable code.
  execFileSync(
    "mise",
    ["run", "sforge", "--", "build", "--skip", "test", "--skip", "script"],
    {
      cwd: resolve(root, "contracts"),
      stdio: "inherit",
      env: { ...process.env, FOUNDRY_BYTECODE_HASH: "none" },
    },
  );
}

export async function present(record: RecordOnChain) {
  const code = await node.getCode({ address: record.address });
  if (!code || keccak256(code) !== record.code) return false;
  // A wipe can reuse the same nonce and produce the same contract address.
  const receipt = await node
    .getTransactionReceipt({ hash: record.hash })
    .catch((error) => {
      if (error.name === "TransactionReceiptNotFoundError") return null;
      throw error;
    });
  return (
    receipt?.contractAddress?.toLowerCase() === record.address.toLowerCase()
  );
}

// Constructor deadlines vary with every build. Compare the creation code and
// stable links only, then verify that this chain still has the saved deployment.
export async function reusable(
  old: RecordOnChain | undefined,
  build: Hex,
  parent: Address | undefined,
  verify = present,
) {
  return old?.build === build && old.parent === parent && (await verify(old));
}

export async function deploy(fresh = false): Promise<Session> {
  const owner = await verifyNode();
  const state: Manifest =
    !fresh && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  async function ensure(
    name: Name,
    create: (bytecode: Hex) => Promise<Hex>,
    parent?: Address,
  ) {
    const path = resolve(root, `contracts/out/${name}.sol/${name}.json`);
    const bytecode: Hex = JSON.parse(readFileSync(path, "utf8")).bytecode
      .object;
    const build = keccak256(bytecode);
    const old = state[name];
    if (old && (await reusable(old, build, parent))) {
      console.log(`Reusing ${name} at ${old.address}`);
      return old;
    }
    const hash = await create(bytecode);
    const address = (await mined(hash)).contractAddress;
    if (!address) throw new Error(`No deployment address for ${name}`);
    const code = await node.getCode({ address });
    if (!code) throw new Error(`Missing runtime code for ${name}`);
    const record = { address, hash, code: keccak256(code), build, parent };
    state[name] = record;
    if (name === "MarchMadness") state.rounds = 0;
    save(state);
    console.log(`Deployed ${name} at ${address}`);
    return record;
  }

  const deadline = (await node.getBlock()).timestamp + 3600n;
  const main = await ensure("MarchMadness", (bytecode) =>
    node.deployContract({
      account: owner,
      abi: MarchMadnessAbi,
      bytecode,
      args: [2027, parseEther("1"), deadline],
    }),
  );
  const groups = await ensure(
    "BracketGroups",
    (bytecode) =>
      node.deployContract({
        account: owner,
        abi: BracketGroupsAbi,
        bytecode,
        args: [main.address],
      }),
    main.address,
  );
  const mirror = await ensure("BracketMirror", (bytecode) =>
    node.deployContract({
      account: owner,
      abi: BracketMirrorAbi,
      bytecode,
    }),
  );
  return {
    state,
    owner,
    main,
    mm: getContract({
      address: main.address,
      abi: MarchMadnessAbi,
      client: node,
    }),
    groups: getContract({
      address: groups.address,
      abi: BracketGroupsAbi,
      client: node,
    }),
    mirror: getContract({
      address: mirror.address,
      abi: BracketMirrorAbi,
      client: node,
    }),
  };
}

export interface Session {
  state: Manifest;
  owner: Address;
  main: RecordOnChain;
  mm: GetContractReturnType<typeof MarchMadnessAbi, typeof node>;
  groups: GetContractReturnType<typeof BracketGroupsAbi, typeof node>;
  mirror: GetContractReturnType<typeof BracketMirrorAbi, typeof node>;
}
