// @ts-check
// The four-network table is the one place a CAIP-2, its USDC contract and its
// profile are written down. A typo here signs the wrong asset, so every value
// is asserted against the spec rather than trusted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NETWORKS, NETWORK_NAMES, familyOf, labelOf, networkName, profileOfNetwork } from "../../src/buy/networks.js";

test("the table has the four networks with the spec's CAIP-2 and USDC values", () => {
  assert.deepEqual([...NETWORK_NAMES].sort(), ["base", "base-sepolia", "solana", "solana-devnet"]);
  assert.deepEqual(NETWORKS.base, {
    profile: "mainnet",
    caip2: "eip155:8453",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    label: NETWORKS.base.label,
  });
  assert.deepEqual(NETWORKS.solana, {
    profile: "mainnet",
    caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    label: NETWORKS.solana.label,
  });
  assert.deepEqual(NETWORKS["base-sepolia"], {
    profile: "testnet",
    caip2: "eip155:84532",
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    label: NETWORKS["base-sepolia"].label,
  });
  assert.deepEqual(NETWORKS["solana-devnet"], {
    profile: "testnet",
    caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    label: NETWORKS["solana-devnet"].label,
  });
});

test("profile and key family are derived from the table", () => {
  assert.equal(profileOfNetwork("base"), "mainnet");
  assert.equal(profileOfNetwork("solana"), "mainnet");
  assert.equal(profileOfNetwork("base-sepolia"), "testnet");
  assert.equal(profileOfNetwork("solana-devnet"), "testnet");
  assert.equal(familyOf("base"), "evm");
  assert.equal(familyOf("base-sepolia"), "evm");
  assert.equal(familyOf("solana"), "svm");
  assert.equal(familyOf("solana-devnet"), "svm");
});

test("networkName round-trips every CAIP-2 and refuses anything else", () => {
  for (const name of NETWORK_NAMES) assert.equal(networkName(NETWORKS[name].caip2), name);
  assert.equal(networkName("eip155:1"), undefined);
  assert.equal(networkName(""), undefined);
});

test("CAIP-2 and USDC values are unique across the table", () => {
  const caip2s = NETWORK_NAMES.map((n) => NETWORKS[n].caip2);
  const assets = NETWORK_NAMES.map((n) => NETWORKS[n].usdc);
  assert.equal(new Set(caip2s).size, 4);
  assert.equal(new Set(assets).size, 4);
});

test("labelOf names the chain and keeps the CAIP-2 visible", () => {
  for (const name of NETWORK_NAMES) {
    assert.equal(labelOf(NETWORKS[name].caip2), `${NETWORKS[name].label} (${NETWORKS[name].caip2})`);
  }
  assert.equal(labelOf("eip155:1"), "eip155:1");
});