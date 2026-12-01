// @ts-check
// The seller's four-network table is the only place a CAIP-2, a Solana mint
// and its default RPC are written down. A typo here makes the 402 advertise a
// chain the facilitator cannot settle, so the values are asserted against the
// spec, not trusted from the table under test.
import { test } from "node:test";
import assert from "node:assert/strict";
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

test("X402_RPC_URL is read only in rpcFor, never a second time at module load", () => {
  const files = readdirSync(HERE).filter((f) => f.endsWith(".js") && f !== "generated.js");
  const hits = files.flatMap((f) =>
    [...readFileSync(join(HERE, f), "utf8").matchAll(/process\.env\.X402_RPC_URL/g)].map(() => f),
  );
  assert.deepEqual(hits, ["networks.js"]);
});