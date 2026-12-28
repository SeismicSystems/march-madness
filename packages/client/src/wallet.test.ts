import { expect, test } from "bun:test";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  type Hex,
  zeroHash,
} from "viem";
import { MarchMadnessUserClient } from "./client.ts";
import { BracketGroupsUserClient } from "./groups.ts";
import type { NativeWallet } from "./wallet.ts";

const address = "0x1111111111111111111111111111111111111111";
const from = "0x2222222222222222222222222222222222222222";
const bracket = "0x8000000000000001";
const paddedBracket = bracket.padEnd(66, "0");

function setup() {
  const requests: { method: string; params?: unknown }[] = [];
  const wallet: NativeWallet = {
    account: { address: from },
    chainId: 31337,
    provider: {
      async request(request) {
        requests.push(request);
        if (request.method === "eth_sendTransaction") return zeroHash;
        if (request.method === "seismic_call") return paddedBracket;
        throw new Error("Unexpected wallet RPC");
      },
    },
  };
  const publicClient = createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method === "eth_getBlockByNumber") return { timestamp: "0x1" };
        if (method === "eth_call") {
          const selector = params[0].data;
          // fee and deadline
          if (selector === "0x072ea61c" || selector === "0xf9c55115") {
            return encodeAbiParameters([{ type: "uint256" }], [111n]);
          }
        }
        throw new Error(
          "Unexpected public RPC, private data must stay in the wallet",
        );
      },
    }),
  });

  return {
    wallet,
    requests,
    game: new MarchMadnessUserClient(publicClient, wallet, address),
    groups: new BracketGroupsUserClient(publicClient, wallet, address),
  };
}

test("Seismic Wallet receives exact sbytes8 calldata and the live entry fee only on first submission", async () => {
  const { game, requests } = setup();
  expect(await game.submitBracket(bracket)).toBe(zeroHash);
  await game.updateBracket(bracket);
  expect(requests).toMatchObject([
    {
      method: "eth_sendTransaction",
      params: [
        {
          from,
          to: address,
          chainId: "0x7a69",
          value: "0x6f",
          data: "0x450187b3" + paddedBracket.slice(2),
          seismic: { shielded: true },
        },
      ],
    },
    {
      method: "eth_sendTransaction",
      params: [
        {
          data: "0xe5527c6d" + paddedBracket.slice(2),
          seismic: { shielded: true },
        },
      ],
    },
  ]);
  expect(requests[1]).not.toHaveProperty("params.0.value");
});

test("a private bracket read binds the account, block, chain and contract", async () => {
  const { game, requests } = setup();
  expect(await game.getMyBracket({ blockNumber: 7n })).toBe(bracket);
  expect(requests).toMatchObject([
    {
      method: "seismic_call",
      params: [
        {
          from,
          to: address,
          chainId: "0x7a69",
          blockTag: "0x7",
          data: "0x6bf0c7fd" + from.slice(2).padStart(64, "0"),
        },
      ],
    },
  ]);
});

test("passwords stay shielded while public actions use transparent writes", async () => {
  const { groups, game, requests } = setup();
  const password: Hex = "0x123456789012345678901234";
  await groups.createGroupWithPassword("abc", "ABC", 5n, password);
  await groups.joinGroupWithPassword(1, password, "Alice");
  await game.collectWinnings({ nonce: 0, gas: 100000n });
  expect(requests).toMatchObject([
    {
      params: [
        {
          data: expect.stringMatching(/^0xcc303ba7/),
          seismic: { shielded: true },
          value: "0x5",
        },
      ],
    },
    {
      params: [
        {
          data: expect.stringMatching(/^0x8969359a/),
          seismic: { shielded: true },
        },
      ],
    },
    {
      params: [{ seismic: { shielded: false }, nonce: "0x0", gas: "0x186a0" }],
    },
  ]);
});

test("a rejected shielded submission has no transparent retry", async () => {
  const { wallet, game } = setup();
  let attempts = 0;
  wallet.provider.request = async () => {
    attempts++;
    throw new Error("Rejected by user");
  };
  await expect(game.submitBracket(bracket)).rejects.toThrow("Rejected by user");
  expect(attempts).toBe(1);
});
