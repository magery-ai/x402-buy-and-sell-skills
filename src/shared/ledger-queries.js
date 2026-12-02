// Budget, replay and idempotency queries. Kept apart from
// ledger.js, which owns the file, so both stay inside the 150-line audit limit.
// These are the spend authority: they fail closed, never guess, and treat an
// unresolved `unknown` as money already spent until a `resolved-*` says
// otherwise.

import { parseUsdc } from "./amount.js";

/** @typedef {import("./types.js").LedgerRow} LedgerRow */
/** @typedef {import("./types.js").IdempotencyScope} IdempotencyScope */
/** @typedef {import("./types.js").Micro} Micro */

export const REPLAY_WINDOW_MS = 120_000;
export const IDEMPOTENCY_WINDOW_MS = 7 * 86_400_000;

/** @param {string} ts @returns {string} */
const utcDay = (ts) => ts.slice(0, 10);

/**
 * A `resolved-failed` row releases the reservation it names; nothing else
 * does, so a later `denied` row with the same id cannot free an `unknown`.
 * @param {LedgerRow[]} rows
 * @param {LedgerRow} row
 * @returns {boolean}
 */
function released(rows, row) {
  return rows.some((r) => r.requestId === row.requestId && r.status === "resolved-failed" && r.ts >= row.ts);
}

/**
 * Today's settled spend plus every unresolved `unknown`, whatever day it was
 * written on: a payment stuck at 23:59 must still hold budget at 00:00.
 * `resolved-settled` keeps the original reservation counted,
 * `resolved-failed` releases it.
 * @param {LedgerRow[]} rows
 * @param {Date} now
 * @returns {{ spent: Micro, count: number }}
 */
export function dayTotals(rows, now) {
  const day = utcDay(now.toISOString());
  let spent = 0n;
  let count = 0;
  for (const r of rows) {
    const counts = r.status === "settled" ? utcDay(r.ts) === day : r.status === "unknown" && !released(rows, r);
    if (!counts) continue;
    spent += parseUsdc(r.amount);
    count += 1;
  }
  return { spent, count };
}

/**
 * The 120 s retry guard: the same request sent again by a client that did not
 * see the first response.
 * @param {LedgerRow[]} rows
 * @param {string} id
 * @param {Date} now
 * @param {number} [windowMs]
 * @returns {LedgerRow | undefined}
 */
export function findReplay(rows, id, now, windowMs = REPLAY_WINDOW_MS) {
  const from = now.getTime() - windowMs;
  return rows.filter((r) => r.requestId === id && Date.parse(r.ts) >= from).at(-1);
}

/**
 * The caller's explicit promise: same key, same request, one payment. A
 * settled row wins for seven days; an unresolved `unknown` blocks forever,
 * because a payment that might still settle must not be repeated.
 * @param {LedgerRow[]} rows
 * @param {IdempotencyScope} scope
 * @param {Date} now
 * @returns {LedgerRow | undefined}
 */
export function findByIdempotency(rows, scope, now) {
  if (scope.key === "") return undefined;
  const match = (/** @type {LedgerRow} */ r) =>
    r.idempotencyKey === scope.key &&
    r.host === scope.host &&
    r.method === scope.method &&
    r.path === scope.path &&
    r.bodyHash === scope.bodyHash;
  const blocked = rows.filter((r) => r.status === "unknown" && match(r) && !released(rows, r)).at(-1);
  if (blocked) return blocked;
  const from = now.getTime() - IDEMPOTENCY_WINDOW_MS;
  return rows.filter((r) => r.status === "settled" && match(r) && Date.parse(r.ts) >= from).at(-1);
}

/**
 * The unresolved reservation for an id, if any. A `resolved-settled` closes
 * the id permanently: the money is spent. A `resolved-failed` only releases
 * the unknowns written before it, so a retry of the same request after a
 * failed resolution is a new reservation and stays resolvable.
 * @param {LedgerRow[]} rows
 * @param {string} id
 * @returns {LedgerRow | undefined}
 */
export function findUnresolved(rows, id) {
  const mine = rows.filter((r) => r.requestId === id);
  if (mine.some((r) => r.status === "resolved-settled")) return undefined;
  return mine.filter((r) => r.status === "unknown" && !released(rows, r)).at(-1);
}