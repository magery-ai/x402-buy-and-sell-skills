// The five commands. Each returns nothing on success; `cli.js`
// turns the thrown class into the exit code, so no command decides a code.
//
// Two rules hold here. `status` prints addresses and the policy, never key
// material. `resolve` is the only command that writes a `resolved-*` row, and
// it does so under the same lock every pay holds, so a concurrent pay cannot
// interleave with the resolution and double-spend the reservation.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { formatUsdc } from "../shared/amount.js";
import { POLICY_FILE, loadPolicy } from "../shared/policy.js";
import { readRows, resolveRow, withLock } from "../shared/ledger.js";
import { addresses, initWallet } from "./wallet.js";
import { pay } from "./pay.js";
import { parseArgs, parseHeader, parseNetworks, UsageError } from "./args.js";

/** @param {string} line */
const out = (line) => process.stdout.write(`${line}\n`);
/** @param {string} line */
const err = (line) => process.stderr.write(`${line}\n`);

/** @param {string[]} positionals */
function noPositionals(positionals) {
  if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
}

/**
 * One line, minus the newline that echo and heredocs add. Used for an imported
 * key and for `--data -`; neither is ever echoed back.
 * @returns {Promise<string>}
 */
async function readStdin() {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

/** @param {unknown} value @returns {string | undefined} */
const str = (value) => (typeof value === "string" ? value : undefined);

/** @param {string} home @param {string[]} argv */
export async function init(home, argv) {
  const { positionals, opts } = parseArgs(argv, {
    import: "flag",
    "key-file": "value",
    networks: "value",
    force: "flag",
  });
  noPositionals(positionals);
  const keyFile = str(opts["key-file"]);
  const input = opts.import === true ? (keyFile === undefined ? await readStdin() : readFileSync(keyFile, "utf8")) : undefined;
  const info = await initWallet(home, {
    import: opts.import === true,
    force: opts.force === true,
    networks: parseNetworks(opts.networks),
    input,
  });
  if (info.evm !== undefined) out(`evm: ${info.evm}`);
  if (info.svm !== undefined) out(`svm: ${info.svm}`);
  out(`policy: ${join(home, POLICY_FILE)} (closed: every cap is zero and no host is allowed)`);
  if (info.backup !== undefined) out(`backup: ${info.backup}`);
  out("next: edit the policy outside the agent's reach, then fund the address");
}

/** @param {string} home @param {string[]} argv */
export async function status(home, argv) {
  const { positionals } = parseArgs(argv, {});
  noPositionals(positionals);
  const keys = await addresses(home);
  if (keys.evm !== undefined) out(`evm: ${keys.evm}`);
  if (keys.svm !== undefined) out(`svm: ${keys.svm}`);
  const policyPath = join(home, POLICY_FILE);
  if (!existsSync(policyPath)) {
    out(`policy: missing (${policyPath}); run x402-buy init`);
    return;
  }
  const p = loadPolicy(home);
  out(
    `policy: maxPerRequest ${formatUsdc(p.maxPerRequest)} USDC, dailyBudget ${formatUsdc(p.dailyBudget)} USDC, ` +
      `dailyCount ${p.dailyCount}, confirmAbove ${formatUsdc(p.confirmAbove)} USDC, allow ${p.allow.length}`,
  );
}

/** @param {string} home @param {string[]} argv */
export async function payCommand(home, argv) {
  const { positionals, opts } = parseArgs(argv, {
    method: "value",
    data: "value",
    header: "multi",
    "idempotency-key": "value",
  });
  const [url, ...extra] = positionals;
  if (url === undefined) throw new UsageError("pay needs a URL");
  if (extra.length > 0) throw new UsageError(`unexpected argument ${extra[0]}`);
  const data = opts.data === "-" ? await readStdin() : str(opts.data);
  /** @type {Record<string, string>} */
  const headers = {};
  for (const raw of /** @type {string[]} */ (opts.header ?? [])) {
    const [name, value] = parseHeader(raw);
    headers[name] = value;
  }
  const result = await pay({
    url,
    home,
    ...(data === undefined ? {} : { body: data }),
    ...(str(opts.method) === undefined ? {} : { method: str(opts.method) }),
    headers,
    ...(str(opts["idempotency-key"]) === undefined ? {} : { idempotencyKey: str(opts["idempotency-key"]) }),
  });
  if (result.replay) err("replay: this request already settled; the cached body follows and nothing was sent");
  if (result.body !== "") out(result.body);
}

/** @param {string} home @param {string[]} argv */
export async function receipts(home, argv) {
  const { positionals, opts } = parseArgs(argv, { limit: "value" });
  noPositionals(positionals);
  const limit = opts.limit === undefined ? 20 : Number(opts.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new UsageError("--limit needs a positive integer");
  const rows = readRows(home);
  if (rows.length === 0) {
    out("no receipts yet");
    return;
  }
  for (const r of rows.slice(-limit)) {
    out(`${r.ts}  ${r.status.padEnd(16)} ${r.amount} USDC  ${r.host}${r.path}  ${r.requestId}`);
  }
}

/** @param {string} home @param {string[]} argv */
export async function resolve(home, argv) {
  const { positionals } = parseArgs(argv, {});
  const [id, outcome, ...extra] = positionals;
  if (id === undefined || (outcome !== "settled" && outcome !== "failed") || extra.length > 0) {
    throw new UsageError("usage: x402-buy resolve <requestId> <settled|failed>");
  }
  // The lock makes "is it still unresolved?" and the resolution one step: two
  // resolves cannot append one settled and one failed row for the same id.
  await withLock(home, async () => resolveRow(home, id, outcome));
  out(`resolved ${id} as ${outcome}`);
}