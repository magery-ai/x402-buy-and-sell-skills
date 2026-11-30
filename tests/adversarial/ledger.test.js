// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { makeHome } from "../helpers/tmp-home.js";
import { appendRow, dayTotals, readRows, requestId } from "../../src/shared/ledger.js";
import { withLock } from "../../src/shared/lock.js";
import { formatUsdc, parseUsdc } from "../../src/shared/amount.js";

const BUDGET = parseUsdc("0.01");
const PRICE = parseUsdc("0.01");

/**
 * The shape Task 7's pay() will use: read the ledger, decide, append, all while
 * holding the lock. If the lock or the day math is wrong, both spenders pass
 * preflight and the budget is exceeded.
 * @param {string} home
 * @param {string} tag
 * @param {Date} now
 * @returns {Promise<string>}
 */
function spend(home, tag, now) {
  return withLock(home, async () => {
    const totals = dayTotals(readRows(home), now);
    const ok = totals.spent + PRICE <= BUDGET && totals.count + 1 <= 1;
    const url = `https://api.example.com/${tag}`;
    appendRow(home, {
      ts: now.toISOString(),
      host: "api.example.com",
      url,
      path: `/${tag}`,
      method: "GET",
      bodyHash: "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      amount: formatUsdc(PRICE),
      asset: "USDC",
      network: "eip155:84532",
      payTo: "0xabc",
      status: ok ? "settled" : "denied",
      requestId: requestId("GET", new URL(url)),
    });
    return ok ? "settled" : "denied";
  });
}

test("two concurrent spenders cannot both take the last of the budget", async () => {
  const { home, cleanup } = await makeHome();
  const now = new Date("2026-11-29T12:00:00Z");
  try {
    const results = await Promise.all([spend(home, "a", now), spend(home, "b", now)]);
    assert.deepEqual(results.sort(), ["denied", "settled"]);
    const totals = dayTotals(readRows(home), now);
    assert.equal(totals.spent, BUDGET);
    assert.equal(totals.count, 1);
  } finally {
    await cleanup();
  }
});

test("an unknown written before midnight still blocks spending after it", async () => {
  const { home, cleanup } = await makeHome();
  const before = new Date("2026-11-28T23:59:30Z");
  const after = new Date("2026-11-29T00:00:30Z");
  try {
    await withLock(home, async () => {
      appendRow(home, {
        ts: before.toISOString(),
        host: "api.example.com",
        url: "https://api.example.com/x",
        path: "/x",
        method: "GET",
        bodyHash: "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        amount: formatUsdc(PRICE),
        asset: "USDC",
        network: "eip155:84532",
        payTo: "0xabc",
        status: "unknown",
        validBefore: new Date(before.getTime() + 300_000).toISOString(),
        requestId: "sha256:unknown-1",
      });
    });
    assert.equal(await spend(home, "next-day", after), "denied");
    assert.equal(dayTotals(readRows(home), after).count, 1);
  } finally {
    await cleanup();
  }
});

test("a corrupt ledger line cannot be used to reset the budget", async () => {
  const { home, cleanup } = await makeHome();
  const now = new Date("2026-11-29T12:00:00Z");
  try {
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    await withLock(home, async () => {
      appendRow(home, {
        ts: now.toISOString(),
        host: "api.example.com",
        url: "https://api.example.com/x",
        path: "/x",
        method: "GET",
        bodyHash: "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        amount: formatUsdc(PRICE),
        asset: "USDC",
        network: "eip155:84532",
        payTo: "0xabc",
        status: "settled",
        requestId: "sha256:settled-1",
      });
      writeFileSync(join(home, "ledger.jsonl"), "{corrupt\n", { flag: "a" });
    });
    assert.equal(await spend(home, "after-corrupt", now), "denied");
  } finally {
    await cleanup();
  }
});

test("two spenders on one home serialize the whole critical section", async () => {
  const { home, cleanup } = await makeHome();
  const now = new Date("2026-11-29T12:00:00Z");
  const order = /** @type {string[]} */ ([]);
  try {
    await Promise.all(
      ["a", "b", "c"].map((tag) =>
        withLock(home, async () => {
          order.push(`${tag}:in`);
          await sleep(10);
          order.push(`${tag}:out`);
        }),
      ),
    );
    for (let i = 0; i < order.length; i += 2) {
      assert.match(order[i], /:in$/);
      assert.equal(order[i].slice(0, 1), order[i + 1].slice(0, 1));
    }
  } finally {
    await cleanup();
  }
});