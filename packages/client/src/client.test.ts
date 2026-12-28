import { expect, test } from "bun:test";
import { createPublicClient, custom, zeroAddress } from "viem";

import { MarchMadnessUserClient } from "./client";

test("getMyBracket reads publicly at the requested block's deadline after a time jump", async () => {
  const deadline = BigInt(Math.floor(Date.now() / 1000)) + 3600n;
  const bracket = "0x8000000000000001";
  const publicClient = createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method === "eth_getBlockByNumber") {
          expect(params[0]).toBe("0x7");
          return { timestamp: `0x${deadline.toString(16)}` };
        }
        throw new Error(`Unexpected RPC request ${method}`);
      },
    }),
  });
  // No signing capability is needed once the block reaches the deadline.
  type Wallet = ConstructorParameters<typeof MarchMadnessUserClient>[1];
  const wallet: Partial<Wallet> = {
    account: { address: zeroAddress, type: "json-rpc" },
  };
  const user = new MarchMadnessUserClient(
    publicClient,
    wallet as Wallet,
    zeroAddress,
  );
  user.getSubmissionDeadline = async () => deadline;
  user.getBracket = async (account, opts) => {
    expect(account).toBe(zeroAddress);
    expect(opts?.blockNumber).toBe(7n);
    return bracket;
  };

  expect(await user.getMyBracket({ blockNumber: 7n })).toBe(bracket);
});
