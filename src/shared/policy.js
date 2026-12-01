// Policy loading: the filesystem and the public surface. Shape
// validation lives in policy-schema.js so both files stay under the 150-line
// audit limit. Every rejection is a PolicyError the CLI turns into exit 2.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatUsdc } from "./amount.js";
import { PolicyError, parsePolicy } from "./policy-schema.js";

/** @typedef {import("./types.js").Policy} Policy */
/** @typedef {import("./types.js").Micro} Micro */

export { PolicyError };

export const POLICY_FILE = "policy.json";
export const POLICY_MODE = 0o444;

/** Every cap at zero and no allowlist: payable nothing until a human edits it. @returns {Policy} */
export function closedPolicy() {
  return { maxPerRequest: 0n, dailyBudget: 0n, dailyCount: 0, confirmAbove: 0n, allow: [] };
}

/**
 * @param {Policy} p
 * @param {Micro} amount
 * @returns {boolean}
 */
export function needsApproval(p, amount) {
  return amount > p.confirmAbove;
}

/**
 * The one writer shape, so init (Task 6) and the tests cannot drift on key
 * order, bigint formatting or which keys exist.
 * @param {Policy} p
 * @returns {string}
 */
export function policyToJson(p) {
  const out = {
    maxPerRequest: formatUsdc(p.maxPerRequest),
    dailyBudget: formatUsdc(p.dailyBudget),
    dailyCount: p.dailyCount,
    confirmAbove: formatUsdc(p.confirmAbove),
    allow: p.allow.map((a) => {
      if (a.payTo === undefined && a.network === undefined) return a.host;
      return {
        host: a.host,
        ...(a.payTo === undefined ? {} : { payTo: a.payTo }),
        ...(a.network === undefined ? {} : { network: a.network }),
      };
    }),
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * Missing, unreadable or unparsable policy = deny everything, with a message
 * the user can act on. `dir` is a profile directory, not the x402 home.
 * @param {string} dir
 * @param {"mainnet"|"testnet"} profile
 * @returns {Policy}
 */
export function loadPolicy(dir, profile) {
  const path = join(dir, POLICY_FILE);
  /** @type {string} */
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") throw new PolicyError(`policy missing: ${path}`);
    throw new PolicyError(`${path}: unreadable (${e instanceof Error ? e.message : String(e)})`);
  }
  return parsePolicy(path, text, profile);
}