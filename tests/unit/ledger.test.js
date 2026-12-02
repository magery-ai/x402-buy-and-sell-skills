// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHome } from "../helpers/tmp-home.js";
import { normalizeHost } from "../../src/shared/hosts.js";
import {
  IDEMPOTENCY_WINDOW_MS,
  LedgerError,
  appendRow,
  bodyHash,
  cachePath,
  dayTotals,
  findByIdempotency,
  findReplay,
  findUnresolved,
  readRows,
  requestId,
  resolveRow,
} from "../../src/shared/ledger.js";

const NOW = new Date("2026-11-29T10:00:00Z");
const EMPTY = bodyHash();
let seq = 0;

/**
 * @param {Partial<import("../../src/shared/types.js").LedgerRow>} [over]
 * @returns {import("../../src/shared/types.js").LedgerRow}
 */
function row(over = {}) {
  seq += 1;
  return {
    ts: NOW.toISOString(),
    host: "api.example.com",
    url: "https://api.example.com/v1/x",
    path: "/v1/x",
    method: "GET",
    bodyHash: EMPTY,
    amount: "0.010000",
    asset: "USDC",
    network: "eip155:84532",
    payTo: "0xabc",
    status: "settled",
    requestId: `sha256:${String(seq).padStart(64, "0")}`,
    ...over,
  };
}

const at = (/** @type {string} */ iso) => new Date(iso);
const daysAgo = (/** @type {number} */ n) => new Date(NOW.getTime() - n * 86_400_000);
const daysLater = (/** @type {number} */ n) => new Date(NOW.getTime() + n * 86_400_000);

test("appendRow and readRows round-trip a row", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const r = row();
    appendRow(home, r);
    assert.deepEqual(readRows(home), [r]);
  } finally {
    await cleanup();
  }
});

test("appendRow repairs a missing trailing newline instead of merging two rows", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const first = row();
    writeFileSync(join(home, "ledger.jsonl"), JSON.stringify(first)); // crash before the \n
    const second = row();
    appendRow(home, second);
    assert.deepEqual(readRows(home), [first, second]);
  } finally {
    await cleanup();
  }
});

test("readRows skips a corrupt line with a warning instead of throwing", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const good = row();
    writeFileSync(join(home, "ledger.jsonl"), `{not json\n${JSON.stringify(good)}\n`);
    assert.deepEqual(readRows(home), [good]);
  } finally {
    await cleanup();
  }
});

test("missing ledger file reads as empty", async () => {
  const { home, cleanup } = await makeHome();
  try {
    assert.deepEqual(readRows(home), []);
  } finally {
    await cleanup();
  }
});

test("200 concurrent appends produce 200 parseable lines", async () => {
  const { home, cleanup } = await makeHome();
  try {
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        for (let i = 0; i < 20; i++) appendRow(home, row());
      }),
    );
    const text = readFileSync(join(home, "ledger.jsonl"), "utf8");
    const lines = text.split("\n").filter((l) => l !== "");
    assert.equal(lines.length, 200);
    for (const l of lines) assert.doesNotThrow(() => JSON.parse(l));
  } finally {
    await cleanup();
  }
});

test("dayTotals counts today's settled and every unresolved unknown, across midnight", async () => {
  const settledToday = row({ amount: "0.010000" });
  const settledYesterday = row({ amount: "0.020000", ts: at("2026-11-28T23:00:00Z").toISOString() });
  const denied = row({ amount: "0.500000", status: "denied" });
  const unknownToday = row({ amount: "0.030000", status: "unknown" });
  const unknownYesterday = row({ amount: "0.040000", status: "unknown", ts: at("2026-11-28T23:59:00Z").toISOString() });
  const totals = dayTotals([settledToday, settledYesterday, denied, unknownToday, unknownYesterday], NOW);
  assert.equal(totals.spent, 80_000n); // 0.01 + 0.03 + 0.04
  assert.equal(totals.count, 3);
});

test("an unknown at 23:59 still reserves at 00:05 the next day", async () => {
  const unknown = row({ status: "unknown", ts: at("2026-11-28T23:59:00Z").toISOString() });
  const justAfterMidnight = at("2026-11-29T00:05:00Z");
  assert.equal(dayTotals([unknown], justAfterMidnight).count, 1);
});

test("resolveRow(failed) releases the amount and the count", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const unknown = row({ status: "unknown", amount: "0.030000" });
    appendRow(home, unknown);
    assert.equal(dayTotals(readRows(home), NOW).spent, 30_000n);
    resolveRow(home, unknown.requestId, "failed");
    assert.equal(findUnresolved(readRows(home), unknown.requestId), undefined);
    assert.equal(dayTotals(readRows(home), NOW).spent, 0n);
    assert.equal(dayTotals(readRows(home), NOW).count, 0);
  } finally {
    await cleanup();
  }
});

test("resolveRow(settled) keeps the amount counted and clears the block", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const unknown = row({ status: "unknown", amount: "0.030000" });
    appendRow(home, unknown);
    resolveRow(home, unknown.requestId, "settled");
    assert.equal(findUnresolved(readRows(home), unknown.requestId), undefined);
    assert.equal(dayTotals(readRows(home), NOW).spent, 30_000n);
    assert.equal(dayTotals(readRows(home), NOW).count, 1);
  } finally {
    await cleanup();
  }
});

test("only resolved-* resolves: a later denied row cannot free an unknown", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const unknown = row({ status: "unknown" });
    appendRow(home, unknown);
    appendRow(home, row({ status: "denied", requestId: unknown.requestId }));
    assert.ok(findUnresolved(readRows(home), unknown.requestId));
    assert.equal(dayTotals(readRows(home), NOW).count, 1);
  } finally {
    await cleanup();
  }
});

test("an unknown written after a resolve-failed is still resolvable", () => {
  // The real flow: an unknown is resolved failed, the user retries the same
  // URL, and the retry is unknown too. The first failure must not close the id
  // forever, or the retry's reservation can never be released.
  const first = row({ status: "unknown", ts: "2026-11-29T10:00:00.000Z" });
  const resolved = row({ requestId: first.requestId, status: "resolved-failed", ts: "2026-11-29T10:01:00.000Z" });
  const retry = row({ requestId: first.requestId, status: "unknown", ts: "2026-11-29T10:02:00.000Z" });
  assert.equal(findUnresolved([first, resolved, retry], first.requestId), retry);
});

test("a resolved-settled closes the id permanently", () => {
  // Settled money is spent; a later row with the same request id must not
  // reopen it for resolution.
  const first = row({ status: "unknown", ts: "2026-11-29T10:00:00.000Z" });
  const settled = row({ requestId: first.requestId, status: "resolved-settled", ts: "2026-11-29T10:01:00.000Z" });
  const later = row({ requestId: first.requestId, status: "unknown", ts: "2026-11-29T10:02:00.000Z" });
  assert.equal(findUnresolved([first, settled, later], first.requestId), undefined);
});

test("resolveRow(failed) then a retry unknown can be resolved again", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const first = row({ status: "unknown", ts: "2026-11-29T10:00:00.000Z" });
    appendRow(home, first);
    appendRow(home, row({ requestId: first.requestId, status: "resolved-failed", ts: "2026-11-29T10:01:00.000Z" }));
    const retry = row({
      requestId: first.requestId,
      status: "unknown",
      ts: "2026-11-29T10:02:00.000Z",
      validBefore: "2026-11-29T10:07:00.000Z",
    });
    appendRow(home, retry);

    assert.equal(findUnresolved(readRows(home), first.requestId)?.ts, retry.ts);
    resolveRow(home, first.requestId, "failed");
    assert.equal(findUnresolved(readRows(home), first.requestId), undefined);
  } finally {
    await cleanup();
  }
});

test("resolveRow refuses an id with no unresolved unknown and writes nothing", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const denied = row({ status: "denied" });
    appendRow(home, denied);
    assert.throws(() => resolveRow(home, denied.requestId, "failed"), LedgerError);
    assert.equal(readRows(home).length, 1);

    assert.throws(() => resolveRow(home, "sha256:nope", "settled"), LedgerError);
    assert.equal(readRows(home).length, 1);
  } finally {
    await cleanup();
  }
});

test("resolveRow refuses 'failed' while the authorization could still settle", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const future = new Date(Date.now() + 60_000).toISOString();
    const unknown = row({ status: "unknown", validBefore: future, ts: new Date().toISOString() });
    appendRow(home, unknown);
    assert.throws(() => resolveRow(home, unknown.requestId, "failed"), (e) => e instanceof LedgerError && e.message.includes(future));

    const past = row({ status: "unknown", validBefore: new Date(Date.now() - 60_000).toISOString() });
    appendRow(home, past);
    assert.doesNotThrow(() => resolveRow(home, past.requestId, "failed"));
  } finally {
    await cleanup();
  }
});

test("findReplay is a 120 s retry guard", () => {
  const r = row({ ts: NOW.toISOString() });
  assert.deepEqual(findReplay([r], r.requestId, at("2026-11-29T10:01:59Z")), r);
  assert.equal(findReplay([r], r.requestId, at("2026-11-29T10:02:01Z")), undefined);
  assert.equal(findReplay([r], "sha256:other", NOW), undefined);
});

test("findByIdempotency: same five-part scope within 7 days wins", () => {
  const r = row({ ts: daysAgo(6).toISOString(), idempotencyKey: "K" });
  const scope = { host: "api.example.com", method: "GET", path: "/v1/x", bodyHash: EMPTY, key: "K" };
  assert.deepEqual(findByIdempotency([r], scope, NOW), r);
  // The same row eight days on is outside the seven-day window.
  assert.equal(findByIdempotency([r], scope, daysLater(2)), undefined);
  assert.equal(IDEMPOTENCY_WINDOW_MS, 7 * 86_400_000);
});

test("findByIdempotency: an unknown row blocks regardless of age", () => {
  const old = row({ status: "unknown", ts: daysAgo(30).toISOString(), idempotencyKey: "K" });
  const scope = { host: "api.example.com", method: "GET", path: "/v1/x", bodyHash: EMPTY, key: "K" };
  assert.equal(findByIdempotency([old], scope, NOW), old);
});

test("findByIdempotency: host, method, path, body and key all matter", () => {
  const r = row({ idempotencyKey: "K" });
  const base = { host: "api.example.com", method: "GET", path: "/v1/x", bodyHash: EMPTY, key: "K" };
  assert.ok(findByIdempotency([r], base, NOW));
  for (const over of [
    { host: "other.example.com" },
    { method: "POST" },
    { path: "/v1/x?symbol=ETH" },
    { bodyHash: bodyHash("{}") },
    { key: "K2" },
    { key: "" },
  ]) {
    assert.equal(findByIdempotency([r], { ...base, ...over }, NOW), undefined, JSON.stringify(over));
  }
});

test("findByIdempotency uses normalizeHost, not URL.host", () => {
  const r = row({ host: "api.example.com", idempotencyKey: "K" });
  const weird = normalizeHost(new URL("https://API.Example.COM.:443/v1/x"));
  const scope = { host: weird, method: "GET", path: "/v1/x", bodyHash: EMPTY, key: "K" };
  assert.ok(findByIdempotency([r], scope, NOW));
});

test("requestId ignores header order and name case but not an explicit Authorization", () => {
  const url = new URL("https://api.example.com/v1/x");
  const a = requestId("GET", url, undefined, { "X-Trace": "  abc ", Accept: "json" });
  const b = requestId("GET", url, undefined, { accept: "json", "x-trace": "abc" });
  assert.equal(a, b);
  const c = requestId("GET", url, undefined, { Authorization: "Bearer 1" });
  const d = requestId("GET", url, undefined, { Authorization: "Bearer 2" });
  assert.notEqual(c, d);
  assert.notEqual(requestId("GET", url), c);
});

test("requestId normalizes the host, so spellings of one URL share an id", () => {
  const a = requestId("GET", new URL("https://api.example.com/x"));
  const b = requestId("GET", new URL("https://API.Example.COM.:443/x"));
  assert.equal(a, b);
});

test("requestId is sha256-prefixed and cachePath drops the prefix", () => {
  const id = requestId("GET", new URL("https://api.example.com/x"));
  assert.match(id, /^sha256:[0-9a-f]{64}$/);
  assert.equal(cachePath("/home/x", id), join("/home/x", "cache", `${id.slice("sha256:".length)}.json`));
  assert.equal(bodyHash(""), EMPTY);
  assert.match(EMPTY, /^sha256:[0-9a-f]{64}$/);
});