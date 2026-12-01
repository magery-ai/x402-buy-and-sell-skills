// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHome } from "../helpers/tmp-home.js";
import { AmountError, formatUsdc } from "../../src/shared/amount.js";
import {
  POLICY_FILE,
  POLICY_MODE,
  PolicyError,
  closedPolicy,
  loadPolicy,
  needsApproval,
  policyToJson,
} from "../../src/shared/policy.js";

const EVM_PIN = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";

/** @param {string} home @param {unknown} body @param {number} [mode] */
function write(home, body, mode = 0o600) {
  const path = join(home, POLICY_FILE);
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body), { mode });
  if (mode !== 0o600) chmodSync(path, mode);
  return path;
}

const VALID = {
  maxPerRequest: "0.05",
  dailyBudget: "1.00",
  dailyCount: 20,
  confirmAbove: "0.02",
  allow: ["api.example.com", { host: "localhost:4021", payTo: EVM_PIN }],
};

/** @param {Record<string, unknown>} over */
const withKey = (over) => ({ ...VALID, ...over });

test("loads a valid policy and keeps amounts as micro-USDC bigints", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, VALID);
    const p = loadPolicy(home, "testnet");
    assert.equal(p.maxPerRequest, 50_000n);
    assert.equal(p.dailyBudget, 1_000_000n);
    assert.equal(p.dailyCount, 20);
    assert.equal(p.confirmAbove, 20_000n);
    assert.equal(p.allow.length, 2);
    assert.equal(p.allow[0].host, "api.example.com");
    assert.equal(p.allow[1].payTo, EVM_PIN);
  } finally {
    await cleanup();
  }
});

test("accepts a 0444 file (the mode init writes)", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX modes");
  const { home, cleanup } = await makeHome();
  try {
    write(home, VALID, POLICY_MODE);
    assert.equal(loadPolicy(home, "testnet").dailyCount, 20);
  } finally {
    await cleanup();
  }
});

test("missing policy denies: PolicyError('policy missing')", async () => {
  const { home, cleanup } = await makeHome();
  try {
    assert.throws(() => loadPolicy(home, "testnet"), (e) => e instanceof PolicyError && /policy missing/.test(e.message));
  } finally {
    await cleanup();
  }
});

test("unparsable JSON is a PolicyError naming the path, never a crash", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const path = write(home, "{ not json");
    assert.throws(() => loadPolicy(home, "testnet"), (e) => e instanceof PolicyError && e.message.includes(path));
  } finally {
    await cleanup();
  }
});

test("a non-object policy is rejected", async () => {
  const { home, cleanup } = await makeHome();
  try {
    for (const body of ["[]", "42", "null", '"x"']) {
      write(home, body);
      assert.throws(() => loadPolicy(home, "testnet"), PolicyError, `accepted ${body}`);
    }
  } finally {
    await cleanup();
  }
});

test("an unknown key is an error naming it, not a shrug", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, { ...VALID, dalyBudget: "1" });
    assert.throws(() => loadPolicy(home, "testnet"), (e) => e instanceof PolicyError && /dalyBudget/.test(e.message));
  } finally {
    await cleanup();
  }
});

test("a missing key is an error", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const { dailyCount: _drop, ...withoutCount } = VALID;
    write(home, withoutCount);
    assert.throws(() => loadPolicy(home, "testnet"), (e) => e instanceof PolicyError && /dailyCount/.test(e.message));
  } finally {
    await cleanup();
  }
});

test("confirmAbove above maxPerRequest is unreachable and rejected", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, withKey({ maxPerRequest: "0.01", confirmAbove: "0.02" }));
    assert.throws(() => loadPolicy(home, "testnet"), PolicyError);
    write(home, withKey({ maxPerRequest: "0.02", confirmAbove: "0.02" }));
    assert.equal(loadPolicy(home, "testnet").confirmAbove, 20_000n);
  } finally {
    await cleanup();
  }
});

test("malformed amounts and counts are rejected", async () => {
  const { home, cleanup } = await makeHome();
  try {
    for (const over of [
      { maxPerRequest: "-1" },
      { maxPerRequest: "1e3" },
      { dailyBudget: "1.0000001" },
      { confirmAbove: 0.02 },
      { dailyCount: "20" },
      { dailyCount: 20.5 },
      { dailyCount: -1 },
    ]) {
      write(home, withKey(over));
      assert.throws(() => loadPolicy(home, "testnet"), PolicyError, `accepted ${JSON.stringify(over)}`);
    }
  } finally {
    await cleanup();
  }
});

test("an all-zero policy with no allowlist loads and allows nothing", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, { maxPerRequest: "0", dailyBudget: "0", dailyCount: 0, confirmAbove: "0", allow: [] });
    const p = loadPolicy(home, "testnet");
    assert.equal(p.maxPerRequest, 0n);
    assert.equal(p.allow.length, 0);
    assert.equal(needsApproval(p, 1n), true); // nothing is payable, so approval is moot
  } finally {
    await cleanup();
  }
});

test("allow entries must be bare host[:port] strings or objects", async () => {
  const { home, cleanup } = await makeHome();
  try {
    for (const bad of [
      "http://api.example.com",
      "https://api.example.com",
      "api.example.com/v1",
      "api.example.com?x=1",
      "evil.com@api.example.com",
      "api example.com",
      "",
      42,
      null,
      ["api.example.com"],
    ]) {
      write(home, withKey({ allow: [bad] }));
      assert.throws(() => loadPolicy(home, "testnet"), PolicyError, `accepted ${JSON.stringify(bad)}`);
    }
  } finally {
    await cleanup();
  }
});

test("a non-array allowlist is rejected", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, withKey({ allow: "api.example.com" }));
    assert.throws(() => loadPolicy(home, "testnet"), PolicyError);
  } finally {
    await cleanup();
  }
});

test("entry case and trailing-dot forms load; comparison normalizes later", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, withKey({ allow: ["API.Example.COM.", "localhost:4021"] }));
    const p = loadPolicy(home, "testnet");
    assert.deepEqual(p.allow.map((a) => a.host), ["API.Example.COM.", "localhost:4021"]);
  } finally {
    await cleanup();
  }
});

test("an EVM payTo pin must pass its EIP-55 checksum", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, withKey({ allow: [{ host: "a.example", payTo: EVM_PIN }] }));
    assert.equal(loadPolicy(home, "testnet").allow[0].payTo, EVM_PIN);

    write(home, withKey({ allow: [{ host: "a.example", payTo: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" }] }));
    assert.throws(() => loadPolicy(home, "testnet"), PolicyError);
  } finally {
    await cleanup();
  }
});

test("a base58 payTo pin must decode to 32 bytes", async () => {
  const { base58 } = await import("@scure/base");
  const { home, cleanup } = await makeHome();
  try {
    const ok = base58.encode(new Uint8Array(32).fill(7));
    write(home, withKey({ allow: [{ host: "s.example", payTo: ok }] }));
    assert.equal(loadPolicy(home, "testnet").allow[0].payTo, ok);

    const short = base58.encode(new Uint8Array(31).fill(7));
    write(home, withKey({ allow: [{ host: "s.example", payTo: short }] }));
    assert.throws(() => loadPolicy(home, "testnet"), PolicyError);
  } finally {
    await cleanup();
  }
});

test("needsApproval is strictly above the threshold", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, VALID);
    const p = loadPolicy(home, "testnet");
    assert.equal(needsApproval(p, 20_001n), true);
    assert.equal(needsApproval(p, 20_000n), false);
    assert.equal(needsApproval(p, 1n), false);
  } finally {
    await cleanup();
  }
});

test("closedPolicy is all zeros and an empty allowlist", () => {
  const p = closedPolicy();
  assert.equal(p.maxPerRequest, 0n);
  assert.equal(p.dailyBudget, 0n);
  assert.equal(p.dailyCount, 0);
  assert.equal(p.confirmAbove, 0n);
  assert.deepEqual(p.allow, []);
  assert.equal(formatUsdc(p.maxPerRequest), "0.000000");
  assert.equal(formatUsdc(p.dailyBudget), "0.000000");
  assert.equal(formatUsdc(p.confirmAbove), "0.000000");
});

test("policyToJson writes six-decimal strings and round-trips through loadPolicy", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const json = JSON.parse(policyToJson(closedPolicy()));
    assert.deepEqual(Object.keys(json).sort(), ["allow", "confirmAbove", "dailyBudget", "dailyCount", "maxPerRequest"]);
    assert.equal(json.maxPerRequest, "0.000000");
    assert.equal(json.dailyCount, 0);

    write(home, json, POLICY_MODE);
    assert.deepEqual(loadPolicy(home, "testnet"), closedPolicy());
  } finally {
    await cleanup();
  }
});

test("AmountError is not a PolicyError: a bad amount is wrapped", async () => {
  const { home, cleanup } = await makeHome();
  try {
    write(home, withKey({ maxPerRequest: "nope" }));
    assert.throws(
      () => loadPolicy(home, "testnet"),
      (e) => e instanceof PolicyError && !(e instanceof AmountError),
    );
  } finally {
    await cleanup();
  }
});