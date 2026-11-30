// The ledger row for one pay attempt and the cached body it may leave behind
// Split out of pay.js so the flow reads as a flow: this
// file is the only place that decides what a row says.
//
// A row is append-only and a resolving row is never written here. `validBefore`
// exists on every row that reached a signature, because that is what `resolve
// failed` has to wait for, and it is absent on a denial, which reserved
// nothing.

import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatUsdc } from "../shared/amount.js";
import { cachePath } from "../shared/request-id.js";
import { microOf } from "./pay-offer.js";
import { OutcomeUnknown } from "./pay-errors.js";

/** @typedef {import("../shared/types.js").LedgerRow} LedgerRow */
/** @typedef {import("../shared/types.js").Status} Status */
/**
 * What every row of one attempt repeats. `idempotencyKey` is "" when the
 * caller gave none.
 * @typedef {{
 *   host: string, url: string, path: string, method: string,
 *   bodyHash: string, requestId: string, idempotencyKey: string
 * }} Scope
 */
/** @typedef {{ status: number, body: string, paid: boolean, replay: boolean, tx?: string }} PayResult */
/** @typedef {{ at: Date, reqs: any }} Signed */

const WEEK_MS = 7 * 86_400_000;

/**
 * A denial has no amount, payTo or signature of its own; the row exists so
 * `receipts` can say why nothing was bought.
 * @param {Scope} scope @param {Date} now @param {Status} status
 * @param {{ amount?: string, network?: string, payTo?: string, tx?: string, validBefore?: string }} [d]
 * @returns {LedgerRow}
 */
export function rowOf(scope, now, status, d = {}) {
  return {
    ts: now.toISOString(),
    host: scope.host,
    url: scope.url,
    path: scope.path,
    method: scope.method,
    bodyHash: scope.bodyHash,
    amount: d.amount ?? "0.000000",
    asset: "USDC",
    network: d.network ?? "",
    payTo: d.payTo ?? "",
    status,
    ...(d.tx === undefined ? {} : { tx: d.tx }),
    ...(d.validBefore === undefined ? {} : { validBefore: d.validBefore }),
    requestId: scope.requestId,
    ...(scope.idempotencyKey === "" ? {} : { idempotencyKey: scope.idempotencyKey }),
  };
}

/**
 * The row describes what was actually signed, from the requirements the SDK
 * was about to sign rather than from the probe's copy.
 * @param {Scope} scope @param {Signed} s @param {Status} status @param {string} [tx]
 * @returns {LedgerRow}
 */
export function signedRow(scope, s, status, tx) {
  return rowOf(scope, s.at, status, {
    amount: formatUsdc(microOf(s.reqs.amount)),
    network: String(s.reqs.network),
    payTo: String(s.reqs.payTo),
    validBefore: new Date(s.at.getTime() + Number(s.reqs.maxTimeoutSeconds) * 1000).toISOString(),
    ...(tx === undefined ? {} : { tx }),
  });
}

/**
 * A settled row replays its cached body; an unresolved one blocks, because a
 * payment that may still land must never be repeated.
 * @param {string} home @param {LedgerRow} row @returns {PayResult}
 */
export function replay(home, row) {
  if (row.status === "unknown") {
    throw new OutcomeUnknown(`an earlier attempt (${row.requestId}) has no resolved outcome; run x402-buy resolve ${row.requestId}`);
  }
  /** @type {string} */
  let body = "";
  try {
    body = readFileSync(cachePath(home, row.requestId), "utf8");
  } catch {
    // A resolved receipt without a body is still a receipt.
    process.emitWarning(`replaying ${row.requestId} with no cached body`, "ReplayWarning");
  }
  return { status: 200, body, paid: true, replay: true, ...(row.tx === undefined ? {} : { tx: row.tx }) };
}

/** Nothing in cache/ is read after seven days. @param {string} home @param {Scope} scope @param {Date} now @param {string} body @returns {void} */
export function saveBody(home, scope, now, body) {
  mkdirSync(join(home, "cache"), { recursive: true, mode: 0o700 });
  writeFileSync(cachePath(home, scope.requestId), body, { mode: 0o600 });
  /** @type {string[]} */
  let names;
  try {
    names = readdirSync(join(home, "cache"));
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(home, "cache", name);
    try {
      if (statSync(path).mtimeMs < now.getTime() - WEEK_MS) unlinkSync(path);
    } catch {
      /* already gone */
    }
  }
}