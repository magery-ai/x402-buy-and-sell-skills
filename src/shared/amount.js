// USDC amount primitives: six decimals everywhere, decimal strings
// at the edges, bigint micro-USDC internally). The parser is deliberately
// strict rather than clever: an amount is a policy decision, so "1e3", " 1",
// "-1" or a seventh decimal place is a typo to reject, not a value to interpret.

/** @typedef {import("./types.js").Micro} Micro */

const SCALE = 1_000_000n;
const DECIMAL = /^(\d+)(?:\.(\d{1,6}))?$/;

export class AmountError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "AmountError";
  }
}

/**
 * @param {string} s a non-negative decimal USDC string, at most 6 dp
 * @returns {Micro}
 */
export function parseUsdc(s) {
  if (typeof s !== "string") throw new AmountError(`not a string: ${typeof s}`);
  const m = DECIMAL.exec(s);
  if (!m) throw new AmountError(`not a USDC amount: ${JSON.stringify(s)}`);
  const [, whole, frac = ""] = m;
  return BigInt(whole) * SCALE + BigInt(frac.padEnd(6, "0"));
}

/**
 * Six decimals, never trimmed: a receipt that reads "0.01" is ambiguous about
 * its unit, one that reads "0.010000" is not.
 * @param {Micro} v
 * @returns {string}
 */
export function formatUsdc(v) {
  if (typeof v !== "bigint" || v < 0n) throw new AmountError(`not a micro-USDC amount: ${String(v)}`);
  return `${v / SCALE}.${(v % SCALE).toString().padStart(6, "0")}`;
}

/**
 * @param {Micro} a
 * @param {Micro} b
 * @returns {boolean}
 */
export function lte(a, b) {
  return a <= b;
}