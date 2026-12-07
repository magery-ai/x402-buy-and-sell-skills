// @ts-check
// The only test that moves real USDC without a mock: a Base-mainnet fork.
// It is gated because it needs `anvil`, a Base RPC and a fork that can afford
// the calls. Everything else in the suite proves the client's terms; this
// proves that the signed authorization actually settles and the seller is paid.
//
// Run: X402_ANVIL=1 X402_FORK_RPC=https://... node --test tests/integration/mainnet-fork.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createPublicClient, createWalletClient, encodeAbiParameters, http, keccak256, pad, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { makeHome } from "../helpers/tmp-home.js";
import { NETWORKS } from "../../src/buy/networks.js";
import { readRows } from "../../src/shared/ledger.js";
import { POLICY_FILE, policyToJson } from "../../src/shared/policy.js";
import { parseUsdc } from "../../src/shared/amount.js";
import { initWallet } from "../../src/buy/wallet.js";
import { pay } from "../../src/buy/pay.js";

const BASE = NETWORKS.base;
const BUYER_KEY = `0x${"33".repeat(32)}`;
const FACILITATOR_KEY = `0x${"22".repeat(32)}`;
const BUYER = privateKeyToAccount(/** @type {`0x${string}`} */ (BUYER_KEY));
const FACILITATOR = privateKeyToAccount(/** @type {`0x${string}`} */ (FACILITATOR_KEY));
const PAY_TO = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const PRICE = "1000"; // 0.001 USDC, atomic units
const FUND = 10_000_000n; // 10 USDC
const ERC20_BALANCE = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "balance", type: "uint256" }],
  },
];

/**
 * Writing the token's balance mapping avoids impersonating a whale whose
 * address changes between forks. FiatTokenV2 uses a low mapping slot but the
 * number is not part of the ABI, so try the low slots and keep the one that
 * actually moves balanceOf; a wrong slot lands in unused hash space.
 * @param {any} rpcClient
 * @param {any} publicClient
 * @returns {Promise<bigint>}
 */
async function fundBuyer(rpcClient, publicClient) {
  for (let slot = 0n; slot <= 20n; slot++) {
    const at = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [BUYER.address, slot]));
    await rpcClient.request({ method: "anvil_setStorageAt", params: [BASE.usdc, at, pad(toHex(FUND), { size: 32 })] });
    const balance = await publicClient.readContract({
      address: /** @type {`0x${string}`} */ (BASE.usdc),
      abi: ERC20_BALANCE,
      functionName: "balanceOf",
      args: [BUYER.address],
    });
    if (balance === FUND) return slot;
  }
  throw new Error("could not fund the buyer: no USDC balance slot matched");
}

const ANVIL = spawnSync("anvil", ["--version"], { encoding: "utf8" }).status === 0;
const ENABLED = process.env.X402_ANVIL === "1" && process.env.X402_FORK_RPC !== undefined && ANVIL;

/** @returns {Promise<number>} */
async function freePort() {
  const server = createNetServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** @param {unknown} value @returns {string} */
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64");

/**
 * A paid endpoint whose facilitator is the fork. Two facilitator calls, no
 * mock: verify the buyer's authorization, then settle it on-chain.
 * @param {import("@x402/evm/exact/facilitator").ExactEvmScheme} scheme
 */
async function startForkSeller(scheme) {
  const seller = createServer(async (req, res) => {
    /** @type {import("@x402/core/types").PaymentRequirements} */
    const requirements = {
      scheme: "exact",
      network: /** @type {`${string}:${string}`} */ (BASE.caip2),
      asset: BASE.usdc,
      amount: PRICE,
      payTo: PAY_TO,
      maxTimeoutSeconds: 60,
      extra: { name: "USD Coin", version: "2" },
    };
    const header = req.headers["payment-signature"];
    if (typeof header !== "string") {
      res.writeHead(402, {
        "content-type": "application/json",
        "PAYMENT-REQUIRED": b64({
          x402Version: 2,
          resource: { url: `http://127.0.0.1:${port}/paid`, description: "fork", mimeType: "application/json" },
          accepts: [requirements],
        }),
      });
      res.end("{}");
      return;
    }
    const payload = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    const verified = await scheme.verify(payload, requirements);
    if (!verified.isValid) {
      res.writeHead(402, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: verified.invalidReason ?? "invalid" }));
      return;
    }
    const settled = await scheme.settle(payload, requirements);
    if (!settled.success) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify(settled));
      return;
    }
    res.writeHead(200, { "content-type": "application/json", "PAYMENT-RESPONSE": b64(settled) });
    res.end('{"ok":true}');
  });
  await new Promise((resolve) => seller.listen(0, "127.0.0.1", () => resolve(undefined)));
  const port = /** @type {import("node:net").AddressInfo} */ (seller.address()).port;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => seller.close(() => resolve(undefined))) };
}

test("a Base fork pays the seller and records the on-chain tx", { skip: ENABLED ? false : "set X402_ANVIL=1 and X402_FORK_RPC; anvil must be installed" }, async (t) => {
  const port = await freePort();
  const anvil = spawn("anvil", ["--fork-url", /** @type {string} */ (process.env.X402_FORK_RPC), "--port", String(port), "--host", "127.0.0.1", "--chain-id", "8453", "--silent"], { stdio: "ignore" });
  t.after(() => anvil.kill("SIGKILL"));
  const rpc = `http://127.0.0.1:${port}`;
  const publicClient = createPublicClient({ chain: base, transport: http(rpc) });
  for (let i = 0; i < 120; i++) {
    try {
      await publicClient.getBlockNumber();
      break;
    } catch {
      if (i === 119) throw new Error("anvil did not start");
      await sleep(500);
    }
  }

  // Fund the buyer with USDC and the facilitator with gas; the buyer signs,
  // the facilitator submits.
  const rpcClient = /** @type {any} */ (publicClient);
  await fundBuyer(rpcClient, publicClient);
  // Both fixed test keys resolve to addresses carrying an EIP-7702 delegation on
  // Base mainnet. Strip it in the fork so they behave as plain EOAs; otherwise the
  // strict verifier takes the ERC-1271 path and rejects the ECDSA signature.
  await rpcClient.request({ method: "anvil_setCode", params: [BUYER.address, "0x"] });
  await rpcClient.request({ method: "anvil_setCode", params: [FACILITATOR.address, "0x"] });
  await rpcClient.request({ method: "anvil_setBalance", params: [FACILITATOR.address, toHex(10n ** 19n)] });

  const wallet = createWalletClient({ account: FACILITATOR, chain: base, transport: http(rpc) });
  const scheme = new ExactEvmScheme(
    toFacilitatorEvmSigner(
      /** @type {any} */ ({
        address: FACILITATOR.address,
        readContract: (/** @type {any} */ args) => publicClient.readContract(args),
        verifyTypedData: (/** @type {any} */ args) => publicClient.verifyTypedData(args),
        getCode: (/** @type {any} */ args) => publicClient.getCode(args),
        waitForTransactionReceipt: (/** @type {any} */ args) =>
          publicClient.waitForTransactionReceipt({ hash: args.hash, timeout: 60_000 }),
        writeContract: (/** @type {any} */ args) => wallet.writeContract(args),
        sendTransaction: (/** @type {any} */ args) => wallet.sendTransaction(args),
      }),
    ),
  );
  const seller = await startForkSeller(scheme);
  t.after(() => seller.close());

  const { home, cleanup } = await makeHome();
  t.after(cleanup);
  const x = join(home, "x402");
  await initWallet(x, { import: true, input: BUYER_KEY, networks: ["base"] });
  const policy = join(x, "mainnet", POLICY_FILE);
  chmodSync(policy, 0o600);
  writeFileSync(
    policy,
    policyToJson({
      maxPerRequest: parseUsdc("0.05"),
      dailyBudget: parseUsdc("1.00"),
      dailyCount: 10,
      confirmAbove: parseUsdc("0.005"),
      allow: [{ host: new URL(seller.url).host, network: "base" }],
    }),
  );

  const before = /** @type {bigint} */ (
    await publicClient.readContract({ address: /** @type {`0x${string}`} */ (BASE.usdc), abi: ERC20_BALANCE, functionName: "balanceOf", args: [PAY_TO] })
  );
  const saved = process.env.X402_RPC_URL;
  process.env.X402_RPC_URL = rpc;
  try {
    const result = await pay({ url: `${seller.url}/paid`, home: x });
    assert.equal(result.paid, true);
  } finally {
    if (saved === undefined) delete process.env.X402_RPC_URL;
    else process.env.X402_RPC_URL = saved;
  }
  const after = /** @type {bigint} */ (
    await publicClient.readContract({ address: /** @type {`0x${string}`} */ (BASE.usdc), abi: ERC20_BALANCE, functionName: "balanceOf", args: [PAY_TO] })
  );
  assert.equal(after - before, BigInt(PRICE), "the seller's USDC balance did not increase by the price");

  const [row] = readRows(join(x, "mainnet"));
  assert.equal(row.status, "settled");
  assert.match(String(row.tx), /^0x[0-9a-f]{64}$/, "the ledger row does not carry the fork transaction hash");
  await publicClient.getTransactionReceipt({ hash: /** @type {`0x${string}`} */ (row.tx) });
});