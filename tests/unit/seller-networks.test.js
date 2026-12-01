// @ts-check
// The seller's four-network table is the only place a CAIP-2, a Solana mint
// and its default RPC are written down. A typo here makes the 402 advertise a
// chain the facilitator cannot settle, so the values are asserted against the
// spec, not trusted from the table under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SELL_NETWORKS, SELL_NETWORK_NAMES, isMainnet, rpcFor, serverSchemeFor } from "../../src/sell/networks.js";

const HERE = join(import.meta.dirname, "..", "..", "src", "sell");

test("the table has the four networks with the spec's CAIP-2 values", () => {
  assert.deepEqual([...SELL_NETWORK_NAMES].sort(), ["base", "base-sepolia", "solana", "solana-devnet"]);
  assert.equal(SELL_NETWORKS.base.caip2, "eip155:8453");
  assert.equal(SELL_NETWORKS.solana.caip2, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
  assert.equal(SELL_NETWORKS["base-sepolia"].caip2, "eip155:84532");
  assert.equal(SELL_NETWORKS["solana-devnet"].caip2, "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1");
  assert.equal(new Set(SELL_NETWORK_NAMES.map((n) => SELL_NETWORKS[n].caip2)).size, 4);
});

test("mainnet is exactly Base and Solana mainnet", () => {
  assert.equal(isMainnet("base"), true);
  assert.equal(isMainnet("solana"), true);
  assert.equal(isMainnet("base-sepolia"), false);
  assert.equal(isMainnet("solana-devnet"), false);
});

test("Solana rows carry the right mint and RPC; EVM rows carry neither", () => {
  assert.equal(SELL_NETWORKS.solana.mint, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  assert.equal(SELL_NETWORKS.solana.rpc, "https://api.mainnet-beta.solana.com");
  assert.equal(SELL_NETWORKS["solana-devnet"].mint, "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
  assert.equal(SELL_NETWORKS["solana-devnet"].rpc, "https://api.devnet.solana.com");
  assert.equal(SELL_NETWORKS.base.mint, null);
  assert.equal(SELL_NETWORKS.base.rpc, null);
  assert.equal(SELL_NETWORKS["base-sepolia"].mint, null);
  assert.equal(SELL_NETWORKS["base-sepolia"].rpc, null);
});

test("rpcFor uses the table, and X402_RPC_URL overrides it for either Solana network", () => {
  const saved = process.env.X402_RPC_URL;
  try {
    delete process.env.X402_RPC_URL;
    assert.equal(rpcFor("solana"), "https://api.mainnet-beta.solana.com");
    assert.equal(rpcFor("solana-devnet"), "https://api.devnet.solana.com");
    process.env.X402_RPC_URL = "http://127.0.0.1:8899";
    assert.equal(rpcFor("solana"), "http://127.0.0.1:8899");
    assert.equal(rpcFor("solana-devnet"), "http://127.0.0.1:8899");
  } finally {
    if (saved === undefined) delete process.env.X402_RPC_URL;
    else process.env.X402_RPC_URL = saved;
  }
});

test("rpcFor refuses an EVM network instead of returning a meaningless URL", () => {
  assert.throws(() => rpcFor("base"), /EVM|RPC/);
  assert.throws(() => rpcFor("base-sepolia"), /EVM|RPC/);
});

test("serverSchemeFor picks the family from the CAIP-2", () => {
  assert.equal(serverSchemeFor("base").constructor.name, "ExactEvmScheme");
  assert.equal(serverSchemeFor("base-sepolia").constructor.name, "ExactEvmScheme");
  assert.equal(serverSchemeFor("solana").constructor.name, "ExactSvmScheme");
  assert.equal(serverSchemeFor("solana-devnet").constructor.name, "ExactSvmScheme");
});

test("the SVM 402 carries a fresh blockhash from the network's RPC", async (t) => {
  // A facilitator that simulates on its own node cannot see the buyer's
  // blockhash, so the 402 must embed one from the RPC family it will use.
  /** @type {string[]} */
  const methods = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const call = JSON.parse(body);
      methods.push(call.method);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: call.id,
          result: {
            context: { slot: 1 },
            value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 42 },
          },
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => new Promise((resolve) => server.close(() => resolve(undefined))));
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const saved = process.env.X402_RPC_URL;
  process.env.X402_RPC_URL = `http://127.0.0.1:${port}`;
  try {
    const net = SELL_NETWORKS["solana-devnet"];
    const enhanced = await serverSchemeFor("solana-devnet").enhancePaymentRequirements(
      {
        scheme: "exact",
        network: net.caip2,
        asset: /** @type {string} */ (net.mint),
        amount: "10000",
        payTo: "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1",
        maxTimeoutSeconds: 60,
        extra: {},
      },
      {
        x402Version: 2,
        scheme: "exact",
        network: net.caip2,
        extra: { feePayer: "So11111111111111111111111111111111111111112", transactionVersions: [0] },
      },
      [],
    );
    assert.deepEqual(methods, ["getLatestBlockhash"]);
    assert.equal(enhanced.extra.recentBlockhash, "11111111111111111111111111111111");
    assert.equal(enhanced.extra.lastValidBlockHeight, "42");
    assert.equal(enhanced.extra.feePayer, "So11111111111111111111111111111111111111112");
  } finally {
    if (saved === undefined) delete process.env.X402_RPC_URL;
    else process.env.X402_RPC_URL = saved;
  }
});

test("X402_RPC_URL is read only in rpcFor, never a second time at module load", () => {
  const files = readdirSync(HERE).filter((f) => f.endsWith(".js") && f !== "generated.js");
  const hits = files.flatMap((f) =>
    [...readFileSync(join(HERE, f), "utf8").matchAll(/process\.env\.X402_RPC_URL/g)].map(() => f),
  );
  assert.deepEqual(hits, ["networks.js"]);
});