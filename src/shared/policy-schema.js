// Policy schema validation, split out of policy.js so each file
// stays inside the 150-line audit limit. Talks about text and shape only:
// loadPolicy owns the filesystem, this owns "is this a policy at all".
// Closed by default and strict about shape: a policy the user did not mean to
// write must fail loudly, because the alternative is spending under limits
// they believe they set.
//
// Allow-entry parsing (host, payTo pin, network) lives in allow.js; the two
// modules share one error class from policy-error.js so neither imports the
// other in a cycle.

import { AmountError, parseUsdc } from "./amount.js";
import { parseAllowEntry } from "./allow.js";
import { PolicyError } from "./policy-error.js";

/** @typedef {import("./types.js").Policy} Policy */
/** @typedef {import("./types.js").Micro} Micro */

export { PolicyError };

const KEYS = ["maxPerRequest", "dailyBudget", "dailyCount", "confirmAbove", "allow"];
const AMOUNTS = ["maxPerRequest", "dailyBudget", "confirmAbove"];

/**
 * @param {string} path where the text came from, for the message
 * @param {string} text
 * @param {"mainnet"|"testnet"} profile which profile the policy will govern
 * @returns {Policy}
 */
export function parsePolicy(path, text, profile) {
  /** @type {any} */
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new PolicyError(`${path}: not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PolicyError(`${path}: policy must be a JSON object`);
  }
  const got = Object.keys(raw).sort();
  const want = [...KEYS].sort();
  const extra = got.filter((k) => !want.includes(k));
  const missing = want.filter((k) => !got.includes(k));
  if (extra.length) throw new PolicyError(`${path}: unknown key(s) ${extra.join(", ")}`);
  if (missing.length) throw new PolicyError(`${path}: missing key(s) ${missing.join(", ")}`);

  /** @type {Record<string, Micro>} */
  const amounts = {};
  for (const k of AMOUNTS) {
    try {
      amounts[k] = parseUsdc(raw[k]);
    } catch (e) {
      if (!(e instanceof AmountError)) throw e;
      throw new PolicyError(`${path}: ${k} is not a USDC amount (${e.message})`);
    }
  }
  if (!Number.isInteger(raw.dailyCount) || raw.dailyCount < 0) {
    throw new PolicyError(`${path}: dailyCount must be a non-negative integer`);
  }
  if (amounts.confirmAbove > amounts.maxPerRequest) {
    throw new PolicyError(`${path}: confirmAbove is above maxPerRequest, so approval could never trigger`);
  }
  if (!Array.isArray(raw.allow)) throw new PolicyError(`${path}: allow must be an array`);

  return {
    maxPerRequest: amounts.maxPerRequest,
    dailyBudget: amounts.dailyBudget,
    dailyCount: raw.dailyCount,
    confirmAbove: amounts.confirmAbove,
    allow: raw.allow.map((/** @type {unknown} */ e, /** @type {number} */ i) => parseAllowEntry(path, i, profile, e)),
  };
}