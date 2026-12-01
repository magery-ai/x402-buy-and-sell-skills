// State creation for `init`: the shared key directory and one policy per
// profile. A plain init only fills in what is missing, because after moving
// v0.1 state into testnet/ the repair path must not reset caps a human set.
// Only --force rewrites an existing policy, and it backs up the keys first.

import { chmodSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { POLICY_FILE, POLICY_MODE, closedPolicy, policyToJson } from "../shared/policy.js";
import { PROFILE_NAMES, profileDir } from "../shared/profile.js";

/**
 * @param {string} home
 * @returns {void}
 */
export function ensureStateDirs(home) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // An existing ~/.x402 from `mkdir -p` is 0755; tighten it, but never loosen
  // a directory a human deliberately made more restrictive.
  if ((statSync(home).mode & 0o077) !== 0) chmodSync(home, 0o700);
  mkdirSync(join(home, "keys"), { recursive: true, mode: 0o700 });
  for (const name of PROFILE_NAMES) mkdirSync(profileDir(home, name), { recursive: true, mode: 0o700 });
}

/** @param {string} dir @returns {void} */
function writeClosedPolicy(dir) {
  const path = join(dir, POLICY_FILE);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, policyToJson(closedPolicy()), { mode: 0o600 });
  renameSync(tmp, path); // replaces a 0444 file without needing write permission on it
  chmodSync(path, POLICY_MODE);
}

/**
 * Writes a closed policy wherever one is missing; `force` rewrites both.
 * @param {string} home
 * @param {boolean} force
 * @returns {string[]} the paths it wrote, so init can say which are fresh
 */
export function writeClosedPolicies(home, force) {
  /** @type {string[]} */
  const written = [];
  for (const name of PROFILE_NAMES) {
    const dir = profileDir(home, name);
    const path = join(dir, POLICY_FILE);
    if (!force && existsSync(path)) continue;
    writeClosedPolicy(dir);
    written.push(path);
  }
  return written;
}