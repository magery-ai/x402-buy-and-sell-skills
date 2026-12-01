// @ts-check
// `allow[].network` is what stops a host approved for Base from being paid on
// Solana inside the same profile. Mainnet has no v0.1 policies to stay
// compatible with, so it demands the field; testnet keeps v0.1 semantics.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PolicyError, policyToJson } from "../../src/shared/policy.js";
import { parsePolicy } from "../../src/shared/policy-schema.js";

const CLOSED = { maxPerRequest: "0.05", dailyBudget: "1.00", dailyCount: 10, confirmAbove: "0.00", allow: [] };

/** @param {unknown[]} allow */
const withAllow = (allow) => JSON.stringify({ ...CLOSED, allow });

/** @param {string} text @param {"mainnet"|"testnet"} profile */
const parse = (text, profile) => parsePolicy("policy.json", text, profile);

test("a mainnet entry must name its network", () => {
  assert.throws(() => parse(withAllow([{ host: "a.example" }]), "mainnet"), /network/);
  assert.throws(() => parse(withAllow(["a.example"]), "mainnet"), /network/);
});

test("a mainnet entry cannot name a testnet network or an unknown one", () => {
  assert.throws(() => parse(withAllow([{ host: "a.example", network: "base-sepolia" }]), "mainnet"), /network/);
  assert.throws(() => parse(withAllow([{ host: "a.example", network: "solana-devnet" }]), "mainnet"), /network/);
  assert.throws(() => parse(withAllow([{ host: "a.example", network: "ethereum" }]), "mainnet"), /network/);
});

test("a mainnet entry may pin either mainnet network, and policyToJson keeps it", () => {
  for (const network of ["base", "solana"]) {
    const p = parse(withAllow([{ host: "a.example", network }]), "mainnet");
    assert.equal(p.allow[0].network, network);
    assert.match(policyToJson(p), new RegExp(`"network": "${network}"`));
  }
});

test("a testnet entry may omit the network (v0.1 semantics) and loads unchanged", () => {
  const p = parse(withAllow([{ host: "a.example" }, "b.example"]), "testnet");
  assert.equal(p.allow[0].network, undefined);
  assert.equal(p.allow[1].host, "b.example");
});

test("a testnet entry may pin a testnet network but not a mainnet one", () => {
  for (const network of ["base-sepolia", "solana-devnet"]) {
    assert.equal(parse(withAllow([{ host: "a.example", network }]), "testnet").allow[0].network, network);
  }
  assert.throws(() => parse(withAllow([{ host: "a.example", network: "base" }]), "testnet"), /network/);
});

test("a malformed or unknown network is a PolicyError, never silently ignored", () => {
  for (const network of [42, "", "base-sepolia ", "BASE"]) {
    assert.throws(() => parse(withAllow([{ host: "a.example", network }]), "testnet"), PolicyError);
  }
});