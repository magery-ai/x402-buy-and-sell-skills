// Append-only ledger. History is never rewritten: a resolution
// is a new row with the same requestId and a `resolved-*` status. This file
// owns the file and the one write path; the budget, replay and idempotency
// queries live in ledger-queries.js so both stay inside the audit limit.
// The ledger is the spend authority, so it fails closed: a corrupt line is
// skipped (and warned about), a missing file is empty, and an unparsable
// amount is an error rather than a zero.

import { appendFileSync, closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { findUnresolved } from "./ledger-queries.js";
import { bodyHash, cachePath, requestId } from "./request-id.js";

/** @typedef {import("./types.js").LedgerRow} LedgerRow */

export { LockBusy, withLock } from "./lock.js";
export { bodyHash, cachePath, requestId };
export {
  IDEMPOTENCY_WINDOW_MS,
  REPLAY_WINDOW_MS,
  dayTotals,
  findByIdempotency,
  findReplay,
  findUnresolved,
} from "./ledger-queries.js";

const LEDGER = "ledger.jsonl";

export class LedgerError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "LedgerError";
  }
}

/** @param {string} path @returns {boolean} */
function endsWithNewline(path) {
  try {
    const size = statSync(path).size;
    if (size === 0) return true;
    const fd = openSync(path, "r");
    try {
      const byte = Buffer.alloc(1);
      readSync(fd, byte, 0, 1, size - 1);
      return byte[0] === 0x0a;
    } finally {
      closeSync(fd);
    }
  } catch {
    return true; // no file yet: nothing to repair
  }
}

/**
 * One write in append mode; a missing trailing newline from a crashed process
 * is written first so the torn line stays one bad line and the new row parses.
 * @param {string} home
 * @param {LedgerRow} row
 * @returns {void}
 */
export function appendRow(home, row) {
  const path = join(home, LEDGER);
  appendFileSync(path, `${endsWithNewline(path) ? "" : "\n"}${JSON.stringify(row)}\n`);
}

/**
 * @param {string} home
 * @returns {LedgerRow[]}
 */
export function readRows(home) {
  const path = join(home, LEDGER);
  /** @type {string} */
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return [];
    throw new LedgerError(`${path}: unreadable (${e instanceof Error ? e.message : String(e)})`);
  }
  /** @type {LedgerRow[]} */
  const rows = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // A torn line must not take the budget down with it.
      process.emitWarning(`skipping a corrupt ledger line in ${path}: ${line.slice(0, 80)}`, "LedgerWarning");
    }
  }
  return rows;
}

/**
 * Appends the resolving row; never edits history. Refuses an id with no
 * unresolved `unknown` (a denied or aborted attempt is not a reservation), and
 * refuses `failed` while the authorization could still settle.
 * @param {string} home
 * @param {string} id
 * @param {"settled" | "failed"} outcome
 * @returns {void}
 */
export function resolveRow(home, id, outcome) {
  const rows = readRows(home);
  const target = findUnresolved(rows, id);
  if (!target) throw new LedgerError(`no unresolved payment ${id}; nothing to resolve`);
  if (outcome === "failed" && target.validBefore !== undefined && Date.now() < Date.parse(target.validBefore)) {
    throw new LedgerError(`authorization is valid until ${target.validBefore}; resolve as failed only after that`);
  }
  appendRow(home, {
    ...target,
    ts: new Date().toISOString(),
    status: outcome === "settled" ? "resolved-settled" : "resolved-failed",
  });
}