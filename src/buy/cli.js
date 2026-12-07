// The command surface. This file owns the exit codes and nothing
// else: each failure is classified by `instanceof`, never by a message, because
// an agent branches on the number and a reworded error must not change it.
//
// 0 ok · 2 policy denied · 3 approval required but absent · 4 outcome unknown
// 5 local or pre-payment failure (nothing signed) · 6 paid but remote failed

import { homedir } from "node:os";
import { join } from "node:path";
import { UsageError } from "./args.js";
import { ApprovalDenied } from "./guard.js";
import { OutcomeUnknown, RemoteFailed } from "./pay-errors.js";
import { LockBusy } from "../shared/ledger.js";
import { PolicyError } from "../shared/policy.js";
import { assertNoLegacyLayout } from "../shared/profile.js";
import { init, payCommand, receipts, resolve, status } from "./commands.js";

export const USAGE = `Usage: x402-buy <command> [options]

Commands:
  init [--import [--key-file <path>]] [--networks base,solana,base-sepolia,solana-devnet] [--profile mainnet|testnet] [--force]
  status
  pay <url> [--method GET] [--data -] [--header 'k: v']... [--idempotency-key k] [--testnet]
  receipts [--limit 20] [--testnet]
  resolve <requestId> <settled|failed> [--testnet]

Exit codes: 0 ok, 2 policy denied, 3 approval required but no TTY,
4 payment outcome unknown, 5 local or pre-payment failure (nothing signed),
6 paid but the remote response failed.
`;

/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));

/**
 * @param {unknown} e
 * @returns {number}
 */
function exitCode(e) {
  if (e instanceof ApprovalDenied) {
    process.stderr.write(`x402-buy: ${e.message}\n`);
    return 3;
  }
  if (e instanceof PolicyError) {
    process.stderr.write(`x402-buy: ${e.message}\n`);
    return 2;
  }
  if (e instanceof OutcomeUnknown) {
    process.stderr.write(`x402-buy: ${e.message}\n`);
    return 4;
  }
  if (e instanceof RemoteFailed) {
    process.stderr.write(`x402-buy: ${e.message}\n`);
    if (e.body !== "") process.stderr.write(`${e.body}\n`);
    return 6;
  }
  process.stderr.write(`x402-buy: ${msg(e)}\n`);
  if (e instanceof UsageError) process.stderr.write(`\n${USAGE}`);
  return 5;
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function runCli(argv) {
  const home = process.env.X402_HOME ?? join(homedir(), ".x402");
  try {
    if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
      process.stdout.write(USAGE);
      return 0;
    }
    // Before any command reads or writes state: v0.1's root layout is refused.
    assertNoLegacyLayout(home);
    const [command, ...rest] = argv;
    switch (command) {
      case "init":
        await init(home, rest);
        return 0;
      case "status":
        await status(home, rest);
        return 0;
      case "pay":
        await payCommand(home, rest);
        return 0;
      case "receipts":
        await receipts(home, rest);
        return 0;
      case "resolve":
        await resolve(home, rest);
        return 0;
      default:
        process.stderr.write(`x402-buy: ${command}: not implemented in this build\n`);
        return 5;
    }
  } catch (e) {
    return exitCode(e);
  }
}