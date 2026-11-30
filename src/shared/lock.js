// The advisory lock. It serializes local x402-buy processes on
// one X402_HOME; it cannot coordinate machines, and the docs say so.
//
// Two properties matter. A human sitting at the approval prompt must not look
// like a crashed process, so the holder heartbeats the lock's mtime. And a
// stale takeover must be atomic, or two waiters both take it and both pay:
// `rename` succeeds for exactly one process, and the loser sees ENOENT and
// goes back to waiting.

import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const POLL_MS = 25;

export class LockBusy extends Error {
  /** @param {string} home */
  constructor(home) {
    super(`another x402-buy is running (lock: ${join(home, "lock")}); retry in a moment`);
    this.name = "LockBusy";
  }
}

/** @param {string} home @returns {string} */
const lockPath = (home) => join(home, "lock");

/**
 * @param {string} home
 * @param {string} token
 * @returns {boolean} true when this process now owns the lock
 */
function tryAcquire(home, token) {
  const path = lockPath(home);
  /** @type {number} */
  let fd;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
    return false;
  }
  try {
    writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), target: "", token }));
  } finally {
    closeSync(fd);
  }
  return true;
}

/**
 * @param {string} path the lock's path
 * @param {number} staleMs
 * @param {string} token used to name the takeover artifact
 * @returns {boolean} true when a stale lock was moved aside
 */
function takeOverIfStale(path, staleMs, token) {
  /** @type {import("node:fs").Stats} */
  let st;
  try {
    st = statSync(path);
  } catch {
    return false; // the holder released between EEXIST and now; retry normally
  }
  if (Date.now() - st.mtimeMs <= staleMs) return false;
  try {
    // Exactly one waiter's rename can succeed; the others get ENOENT.
    renameSync(path, `${path}.stale.${token}`);
    return true;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return false;
    throw e;
  }
}

/**
 * Never unlink a successor's lock: a process declared stale may wake up and
 * run its release after another process took over.
 * @param {string} home @param {string} token @returns {void}
 */
function release(home, token) {
  const path = lockPath(home);
  try {
    if (JSON.parse(readFileSync(path, "utf8")).token !== token) return;
    unlinkSync(path);
  } catch {
    /* already gone, or not ours to delete */
  }
}

/**
 * @template T
 * @param {string} home
 * @param {() => Promise<T>} fn
 * @param {{ waitMs?: number, staleMs?: number, heartbeatMs?: number }} [opts]
 * @returns {Promise<T>}
 */
export async function withLock(home, fn, opts = {}) {
  // X402_LOCK_WAIT_MS lets a test prove the busy path without waiting ten
  // seconds for a lock a live process is holding.
  const waitMs = opts.waitMs ?? (Number(process.env.X402_LOCK_WAIT_MS) || 10_000);
  const staleMs = opts.staleMs ?? 300_000;
  const heartbeatMs = opts.heartbeatMs ?? 30_000;
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  const path = lockPath(home);

  for (;;) {
    if (tryAcquire(home, token)) break;
    if (takeOverIfStale(path, staleMs, token)) {
      try {
        unlinkSync(`${path}.stale.${token}`);
      } catch {
        /* best effort */
      }
      continue;
    }
    if (Date.now() >= deadline) throw new LockBusy(home);
    await sleep(Math.max(1, Math.min(POLL_MS, deadline - Date.now())));
  }

  // Held: keep it fresh while fn runs, so a slow approval prompt is not
  // mistaken for a crash. Stop touching a lock we no longer own.
  const beat = () => {
    try {
      const mine = JSON.parse(readFileSync(path, "utf8"));
      if (mine.token !== token) {
        clearInterval(hb);
        return;
      }
      const now = new Date();
      utimesSync(path, now, now);
    } catch {
      clearInterval(hb); // file gone: nothing left to keep alive
    }
  };
  const hb = setInterval(beat, heartbeatMs);
  hb.unref();

  try {
    return await fn();
  } finally {
    clearInterval(hb);
    release(home, token);
  }
}