// The sell command surface. `wrap` validates and writes; `run`
// and `mcp` are the launch commands and take only --config, because the config
// file is the only source of price and payTo. Exit 0 clean, 1 startup failure,
// 5 invalid config or arguments.

import { loadSellConfig, SellConfigError } from "./config.js";
import { main as mcpMain } from "./mcp.js";
import { main as serverMain } from "./server.js";
import { WrapApprovalDenied, wrap } from "./wrap.js";
import { acceptRealMoneyFlag, confirmWrap } from "./wrap-confirm.js";

const USAGE = `Usage: x402-sell <command> [options]

Commands:
  wrap (--target-url <url> | --target-cmd '<json argv>') --price <usd> --pay-to <addr>
       --network base|solana|base-sepolia|solana-devnet [--out <dir>] [--description <text>]
       [--allow-public-target] [--accept-real-money]
  run  --config x402.sell.json
  mcp  --config x402.sell.json

Exit codes: 0 clean shutdown, 1 startup failure, 3 real-money consent denied,
5 invalid config or arguments.
`;

/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));

/**
 * @param {string[]} argv
 * @param {{ values: string[], flags: string[] }} spec
 * @returns {{ opts: Map<string, string>, flags: Set<string> }}
 */
function parse(argv, spec) {
  /** @type {Map<string, string>} */
  const opts = new Map();
  const flags = new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument ${arg}`);
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (spec.flags.includes(name)) {
      flags.add(name);
      continue;
    }
    if (!spec.values.includes(name)) throw new Error(`unknown option --${name}`);
    const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
    if (value === undefined || value === "") throw new Error(`--${name} needs a value`);
    opts.set(name, value);
  }
  return { opts, flags };
}

/** @param {Map<string, string>} opts @param {string} name @returns {string} */
function need(opts, name) {
  const value = opts.get(name);
  if (value === undefined) throw new Error(`--${name} is required`);
  return value;
}

/** JSON argv, never a shell split: the only way an argv crosses three platforms. @param {string} raw @returns {string[]} */
function argvArgument(raw) {
  /** @type {unknown} */
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("--target-cmd must be a JSON array of strings");
  }
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== "string" || v === "")) {
    throw new Error("--target-cmd must be a non-empty JSON array of non-empty strings");
  }
  return value;
}

/** @param {string[]} argv */
async function wrapCommand(argv) {
  const { opts, flags } = parse(argv, {
    values: ["target-url", "target-cmd", "price", "pay-to", "network", "out", "description"],
    flags: ["allow-public-target", "accept-real-money"],
  });
  const url = opts.get("target-url");
  const cmd = opts.get("target-cmd");
  if ((url === undefined) === (cmd === undefined)) throw new Error("wrap needs exactly one of --target-url and --target-cmd");
  /** @type {import("./config.js").SellConfig["target"]} */
  const target = url !== undefined ? { type: "url", url } : { type: "cmd", argv: argvArgument(/** @type {string} */ (cmd)) };
  const network = need(opts, "network");
  const acceptRealMoney = flags.has("accept-real-money") ? acceptRealMoneyFlag(network, opts.get("price"), opts.get("pay-to")) : false;
  const result = await wrap({
    target,
    price: need(opts, "price"),
    payTo: need(opts, "pay-to"),
    network,
    out: opts.get("out"),
    description: opts.get("description"),
    allowPublicTarget: flags.has("allow-public-target"),
    acceptRealMoney,
    confirm: (price, net) => confirmWrap(price, net, { payTo: need(opts, "pay-to"), target }),
  });
  process.stdout.write(`wrote ${result.dir}\n`);
  for (const name of result.files) process.stdout.write(`  ${name}\n`);
}

/** @param {string} command @param {string[]} argv @param {(config: import("./config.js").SellConfig) => Promise<void>} main */
async function launch(command, argv, main) {
  /** @type {string | undefined} */
  let path;
  try {
    const { opts } = parse(argv, { values: ["config"], flags: [] });
    path = opts.get("config");
  } catch (e) {
    throw new SellConfigError(msg(e));
  }
  if (path === undefined) throw new SellConfigError(`${command} needs --config <path>`);
  await main(loadSellConfig(path));
}

/** @param {string[]} argv @returns {Promise<number>} */
export async function runSellCli(argv) {
  /** @type {string} */
  let command = "";
  try {
    if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
      process.stdout.write(USAGE);
      return 0;
    }
    command = argv[0];
    const rest = argv.slice(1);
    switch (command) {
      case "wrap":
        await wrapCommand(rest);
        return 0;
      case "run":
        await launch(command, rest, serverMain);
        return 0;
      case "mcp":
        await launch(command, rest, mcpMain);
        return 0;
      default:
        process.stderr.write(`x402-sell: ${command}: not implemented in this build\n`);
        return 5;
    }
  } catch (e) {
    process.stderr.write(`x402-sell: ${msg(e)}\n`);
    if (e instanceof WrapApprovalDenied) return 3;
    // A launch that got past argument/config validation failed to start: 1.
    const startup = command === "run" || command === "mcp";
    return startup && !(e instanceof SellConfigError) ? 1 : 5;
  }
}