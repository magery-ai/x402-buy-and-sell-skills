// Command-line parsing. One declarative parser for every
// command, so an option a command does not implement is an error rather than a
// silently ignored argument. Nothing here reads policy or the wallet.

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
 * `--networks base-sepolia,solana-devnet`, defaulting to the one chain v0.1
 * creates without asking. An unknown name is refused here, before a key exists.
 * @param {unknown} raw
 * @returns {("base-sepolia" | "solana-devnet")[]}
 */
export function parseNetworks(raw) {
  const names = raw === undefined || raw === true ? ["base-sepolia"] : String(raw).split(",");
  /** @type {("base-sepolia" | "solana-devnet")[]} */
  const out = [];
  for (const name of names.map((n) => n.trim())) {
    if (name !== "base-sepolia" && name !== "solana-devnet") throw new UsageError(`unknown network ${JSON.stringify(name)} (base-sepolia, solana-devnet)`);
    if (!out.includes(name)) out.push(name);
  }
  if (out.length === 0) throw new UsageError("--networks needs at least one network");
  return out;
}