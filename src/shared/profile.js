// The profile boundary. Keys stay shared at the root; everything that
// authorises spending (policy, ledger, cache, lock) lives in exactly one
// profile directory, so a testnet cap can never authorise a mainnet payment.
//
// v0.1 wrote that state at the root. 0.2 has no users to migrate, so it refuses
// the old layout loudly instead of reading, moving or ignoring it: reading a
// legacy policy would spend against a budget the user did not choose, and
// moving it automatically would hide a breaking change.

import { existsSync } from "node:fs";
import { join } from "node:path";

/** @typedef {"mainnet"|"testnet"} ProfileName */

export const DEFAULT_PROFILE = /** @type {ProfileName} */ ("mainnet");
export const PROFILE_NAMES = /** @type {ProfileName[]} */ (["mainnet", "testnet"]);

/** Root-level paths that only v0.1 wrote. `lock` alone is not state. */
export const LEGACY_STATE = ["policy.json", "ledger.jsonl", "cache"];

/**
 * @param {string} home
 * @param {ProfileName} name
 * @returns {string}
 */
export function profileDir(home, name) {
  return join(home, name);
}

/**
 * Called before any command reads or writes state. Throws the one error the
 * CLI turns into exit 5, naming every legacy path and both manual fixes.
 * @param {string} home
 * @returns {void}
 */
export function assertNoLegacyLayout(home) {
  const found = LEGACY_STATE.filter((rel) => existsSync(join(home, rel)));
  if (found.length === 0) return;
  const paths = found.map((rel) => join(home, rel)).join(", ");
  throw new Error(
    `legacy v0.1 state at ${paths}; 0.2 keeps policy, ledger and cache per profile: ` +
      `move them into ${join(home, "testnet")}/, then run \`x402-buy init\` to add the closed mainnet policy, ` +
      "or delete them and re-init",
  );
}