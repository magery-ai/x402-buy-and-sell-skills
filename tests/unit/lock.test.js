// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { makeHome } from "../helpers/tmp-home.js";
import { LockBusy, withLock } from "../../src/shared/lock.js";

const lockPath = (/** @type {string} */ home) => join(home, "lock");
/** @param {string} home @returns {any} */
const lockBody = (home) => JSON.parse(readFileSync(lockPath(home), "utf8"));

/**
 * @param {string} home
 * @param {number} ageMs
 * @param {string} [token]
 */
function staleLock(home, ageMs, token = "dead-holder") {
  writeFileSync(lockPath(home), JSON.stringify({ pid: 1, host: "test", target: "t", token }), { mode: 0o600 });
  const t = new Date(Date.now() - ageMs);
  utimesSync(lockPath(home), t, t);
}

test("two withLock calls on one home run strictly one after the other", async () => {
  const { home, cleanup } = await makeHome();
  const marks = /** @type {string[]} */ ([]);
  try {
    await Promise.all([
      withLock(home, async () => {
        marks.push("a-start");
        await sleep(30);
        marks.push("a-end");
      }),
      withLock(home, async () => {
        marks.push("b-start");
        await sleep(30);
        marks.push("b-end");
      }),
    ]);
    assert.deepEqual(marks, ["a-start", "a-end", "b-start", "b-end"]);
  } finally {
    await cleanup();
  }
});

test("a stale lock is replaced instead of blocking forever", async () => {
  const { home, cleanup } = await makeHome();
  try {
    staleLock(home, 10 * 60_000);
    let ran = false;
    await withLock(home, async () => {
      ran = true;
    });
    assert.equal(ran, true);
    assert.equal(existsSync(lockPath(home)), false);
  } finally {
    await cleanup();
  }
});

test("two waiters taking over one stale lock never overlap", async () => {
  const { home, cleanup } = await makeHome();
  const spans = /** @type {{ who: string, from: number, to: number }[]} */ ([]);
  try {
    staleLock(home, 10 * 60_000);
    /** @param {string} who */
    const enter = (who) => async () => {
      const from = Date.now();
      await sleep(80);
      spans.push({ who, from, to: Date.now() });
    };
    await Promise.all([withLock(home, enter("a")), withLock(home, enter("b"))]);
    assert.equal(spans.length, 2);
    spans.sort((x, y) => x.from - y.from);
    assert.ok(spans[0].to <= spans[1].from, `overlap: ${JSON.stringify(spans)}`);
    assert.deepEqual(new Set(spans.map((s) => s.who)), new Set(["a", "b"]));
  } finally {
    await cleanup();
  }
});

test("a heartbeating holder is not stolen even past staleMs", async () => {
  const { home, cleanup } = await makeHome();
  const log = /** @type {string[]} */ ([]);
  try {
    const a = withLock(
      home,
      async () => {
        log.push("a-start");
        await sleep(300);
        log.push("a-end");
      },
      { staleMs: 150, heartbeatMs: 40 },
    );
    await sleep(200);
    const b = withLock(home, async () => log.push("b"), { staleMs: 150, heartbeatMs: 40 });
    await Promise.all([a, b]);
    assert.deepEqual(log, ["a-start", "a-end", "b"]);
  } finally {
    await cleanup();
  }
});

test("waits out waitMs, then throws LockBusy and leaves the holder's lock alone", async () => {
  const { home, cleanup } = await makeHome();
  try {
    let holderToken = "";
    const holder = withLock(home, async () => {
      holderToken = lockBody(home).token;
      await sleep(250);
    });
    await sleep(30);
    await assert.rejects(
      withLock(home, async () => {}, { waitMs: 60 }),
      (e) => e instanceof LockBusy && /another x402-buy is running/.test(e.message),
    );
    assert.equal(lockBody(home).token, holderToken);
    await holder;
  } finally {
    await cleanup();
  }
});

test("the lock is removed on return and on throw", async () => {
  const { home, cleanup } = await makeHome();
  try {
    await withLock(home, async () => {});
    assert.equal(existsSync(lockPath(home)), false);

    await assert.rejects(withLock(home, async () => {
      throw new Error("boom");
    }), /boom/);
    assert.equal(existsSync(lockPath(home)), false);

    // and the home is usable again
    let ran = false;
    await withLock(home, async () => {
      ran = true;
    });
    assert.equal(ran, true);
  } finally {
    await cleanup();
  }
});

test("a holder that lost its lock cannot delete the successor's", async () => {
  const { home, cleanup } = await makeHome();
  try {
    await withLock(home, async () => {
      writeFileSync(lockPath(home), JSON.stringify({ pid: 2, host: "x", target: "t", token: "successor" }));
    });
    assert.equal(existsSync(lockPath(home)), true);
    assert.equal(lockBody(home).token, "successor");
  } finally {
    await cleanup();
  }
});

test("a stale takeover file does not wedge the home", async () => {
  const { home, cleanup } = await makeHome();
  try {
    staleLock(home, 10 * 60_000);
    writeFileSync(join(home, "lock.takeover"), "");
    const t = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(home, "lock.takeover"), t, t);
    let ran = false;
    await withLock(home, async () => {
      ran = true;
    });
    assert.equal(ran, true);
  } finally {
    await cleanup();
  }
});