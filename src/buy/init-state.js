// State creation for `init`: the shared key directory and one policy per
// profile. A plain init only fills in what is missing, because after moving
// v0.1 state into testnet/ the repair path must not reset caps a human set.
// Only --force rewrites an existing policy, and it backs up the keys first.

import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { POLICY_FILE, POLICY_MODE, closedPolicy, policyToJson } from "../shared/policy.js";
import { DEFAULT_PROFILE, PROFILE_NAMES, profileDir } from "../shared/profile.js";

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
 * A force rewrite is destructive, so the old policy gets a timestamped sibling
 * first. The policy holds caps, not keys, but a human may need to diff what
 * was there before the reset.
 * @param {string} path
 */
function backupPolicy(path) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let target = `${path}.bak-${stamp}`;
  for (let n = 1; existsSync(target); n += 1) target = `${path}.bak-${stamp}-${n}`;
  copyFileSync(path, target);
  chmodSync(target, 0o600);
}

/**
 * Writes a closed policy wherever one is missing. `force` rewrites only the
 * profile being initialised: a testnet re-init must not reset a mainnet budget.
 * @param {string} home
 * @param {boolean} force
 * @param {import("../shared/profile.js").ProfileName} [profile]
 * @returns {string[]} the paths it wrote, so init can say which are fresh
 */
export function writeClosedPolicies(home, force, profile = DEFAULT_PROFILE) {
  /** @type {string[]} */
  const written = [];
  for (const name of PROFILE_NAMES) {
    const dir = profileDir(home, name);
    const path = join(dir, POLICY_FILE);
    const rewrite = force && name === profile;
    if (!rewrite && existsSync(path)) continue;
    if (rewrite && existsSync(path)) backupPolicy(path);
    writeClosedPolicy(dir);
    written.push(path);
  }
  return written;
}