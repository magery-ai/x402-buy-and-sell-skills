// @ts-check
// The profile boundary on disk. Everything that authorises spending lives in
// one of the two profile directories; keys stay shared at the root. v0.1 root
// state is refused, never migrated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHome } from "../helpers/tmp-home.js";
import { DEFAULT_PROFILE, PROFILE_NAMES, assertNoLegacyLayout, profileDir } from "../../src/shared/profile.js";

test("profileDir maps each name to its own directory under the home", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const x = join(home, "x402");
    assert.equal(profileDir(x, "mainnet"), join(x, "mainnet"));
    assert.equal(profileDir(x, "testnet"), join(x, "testnet"));
    assert.notEqual(profileDir(x, "mainnet"), profileDir(x, "testnet"));
  } finally {
    await cleanup();
  }
});

test("mainnet is the default and there are exactly two profiles", () => {
  assert.equal(DEFAULT_PROFILE, "mainnet");
  assert.deepEqual([...PROFILE_NAMES].sort(), ["mainnet", "testnet"]);
});

test("a missing home, a keys-only home and a per-profile home pass", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const x = join(home, "x402");
    assert.doesNotThrow(() => assertNoLegacyLayout(x));

    mkdirSync(join(x, "keys"), { recursive: true });
    mkdirSync(join(x, "mainnet"), { recursive: true });
    mkdirSync(join(x, "testnet"), { recursive: true });
    writeFileSync(join(x, "mainnet", "policy.json"), "{}");
    assert.doesNotThrow(() => assertNoLegacyLayout(x));
  } finally {
    await cleanup();
  }
});

test("legacy root state is refused with both fixes, creating nothing", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const x = join(home, "x402");
    mkdirSync(x, { recursive: true });
    writeFileSync(join(x, "policy.json"), "{}");

    assert.throws(
      () => assertNoLegacyLayout(x),
      (e) => e instanceof Error && /policy\.json[\s\S]*testnet\/[\s\S]*init/.test(e.message),
    );
    assert.equal(existsSync(join(x, "testnet")), false);
    assert.equal(existsSync(join(x, "mainnet")), false);

    rmSync(join(x, "policy.json"));
    mkdirSync(join(x, "cache"));
    assert.throws(() => assertNoLegacyLayout(x), /cache/);
    assert.equal(existsSync(join(x, "testnet")), false);
  } finally {
    await cleanup();
  }
});

test("a root ledger alone is legacy state", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const x = join(home, "x402");
    mkdirSync(x, { recursive: true });
    writeFileSync(join(x, "ledger.jsonl"), "");
    assert.throws(() => assertNoLegacyLayout(x), /ledger\.jsonl/);
  } finally {
    await cleanup();
  }
});

test("one throw names every legacy path it found", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const x = join(home, "x402");
    mkdirSync(join(x, "cache"), { recursive: true });
    writeFileSync(join(x, "policy.json"), "{}");
    writeFileSync(join(x, "ledger.jsonl"), "");

    assert.throws(
      () => assertNoLegacyLayout(x),
      (e) =>
        e instanceof Error &&
        ["policy.json", "ledger.jsonl", "cache"].every((name) => e.message.includes(join(x, name))),
    );
  } finally {
    await cleanup();
  }
});