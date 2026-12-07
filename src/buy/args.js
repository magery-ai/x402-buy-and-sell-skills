// Command-line parsing. One declarative parser for every
// command, so an option a command does not implement is an error rather than a
// silently ignored argument. Nothing here reads policy or the wallet.

import { DEFAULT_PROFILE, PROFILE_NAMES } from "../shared/profile.js";
import { NETWORK_NAMES } from "./networks.js";

export class UsageError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

/**
 * Flags are `--name`, `--name value` or `--name=value`; repeated `multi` flags
 * collect in order. Anything not in `spec` is a usage error.
 * @param {string[]} argv
 * @param {Record<string, "flag" | "value" | "multi">} spec
 * @returns {{ positionals: string[], opts: Record<string, string | true | string[]> }}
 */
export function parseArgs(argv, spec) {
  /** @type {Record<string, string | true | string[]>} */
  const opts = {};
  /** @type {string[]} */
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const kind = spec[name];
    if (kind === undefined) throw new UsageError(`unknown option --${name}`);
    if (kind === "flag") {
      if (eq !== -1) throw new UsageError(`--${name} takes no value`);
      opts[name] = true;
      continue;
    }
    const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
    if (value === undefined || value === "") throw new UsageError(`--${name} needs a value`);
    if (kind === "multi") (/** @type {string[]} */ (opts[name] ??= [])).push(value);
    else opts[name] = value;
  }
  return { positionals, opts };
}

/**
 * `--header 'k: v'` is one explicit request header; a value may contain colons.
 * @param {string} raw
 * @returns {[string, string]}
 */
export function parseHeader(raw) {
  const at = raw.indexOf(":");
  const name = at === -1 ? "" : raw.slice(0, at).trim();
  if (name === "" || /\s/.test(name)) throw new UsageError(`--header must be 'name: value', got ${JSON.stringify(raw)}`);
  return [name, raw.slice(at + 1).trim()];
}

/**
 * `--networks base,solana,base-sepolia,solana-devnet`, defaulting to mainnet
 * Base. An unknown name is refused here, before a key exists.
 * @param {unknown} raw
 * @returns {import("./networks.js").NetworkName[]}
 */
export function parseNetworks(raw) {
  const names = raw === undefined || raw === true ? ["base"] : String(raw).split(",");
  /** @type {import("./networks.js").NetworkName[]} */
  const out = [];
  for (const name of names.map((n) => n.trim())) {
    if (!NETWORK_NAMES.includes(/** @type {any} */ (name))) {
      throw new UsageError(`unknown network ${JSON.stringify(name)} (${NETWORK_NAMES.join(", ")})`);
    }
    if (!out.includes(/** @type {any} */ (name))) out.push(/** @type {any} */ (name));
  }
  if (out.length === 0) throw new UsageError("--networks needs at least one network");
  return out;
}
/**
 * `--profile mainnet|testnet`, defaulting to mainnet. The profile is the state
 * boundary, not a chain: keys stay shared, so a re-init of one profile must
 * never touch the other profile's policy.
 * @param {unknown} raw
 * @returns {import("../shared/profile.js").ProfileName}
 */
export function parseProfile(raw) {
  const name = raw === undefined ? DEFAULT_PROFILE : String(raw);
  if (!PROFILE_NAMES.includes(/** @type {any} */ (name))) {
    throw new UsageError(`unknown profile ${JSON.stringify(name)} (${PROFILE_NAMES.join(", ")})`);
  }
  return /** @type {import("../shared/profile.js").ProfileName} */ (name);
}
