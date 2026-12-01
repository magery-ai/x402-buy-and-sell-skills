// `status` for both profiles. One line per profile, plus which profile `pay`
// uses when no flag is given. The caller prints the addresses; this module
// never sees key material, only the public policy files.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { formatUsdc } from "../shared/amount.js";
import { POLICY_FILE, loadPolicy } from "../shared/policy.js";
import { DEFAULT_PROFILE, PROFILE_NAMES, profileDir } from "../shared/profile.js";

/**
 * @param {string} home
 * @returns {string[]}
 */
export function policyLines(home) {
  /** @type {string[]} */
  const lines = [`default: ${DEFAULT_PROFILE}`];
  for (const name of PROFILE_NAMES) {
    const dir = profileDir(home, name);
    const path = join(dir, POLICY_FILE);
    if (!existsSync(path)) {
      lines.push(`${name}: policy missing (${path}); run x402-buy init`);
      continue;
    }
    const p = loadPolicy(dir, name);
    lines.push(
      `${name}: maxPerRequest ${formatUsdc(p.maxPerRequest)} USDC, dailyBudget ${formatUsdc(p.dailyBudget)} USDC, ` +
        `dailyCount ${p.dailyCount}, confirmAbove ${formatUsdc(p.confirmAbove)} USDC, allow ${p.allow.length}`,
    );
  }
  return lines;
}