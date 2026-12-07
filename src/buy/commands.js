// The five commands. Each returns nothing on success; `cli.js`
// turns the thrown class into the exit code, so no command decides a code.
//
// Two rules hold here. `status` prints addresses and the policy, never key
// material. `resolve` is the only command that writes a `resolved-*` row, and
// it does so under the same lock every pay holds, so a concurrent pay cannot
// interleave with the resolution and double-spend the reservation.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readRows } from "../shared/ledger.js";
import { POLICY_FILE } from "../shared/policy.js";
import { DEFAULT_PROFILE, PROFILE_NAMES, profileDir } from "../shared/profile.js";
import { addresses, initWallet } from "./wallet.js";
import { pay } from "./pay.js";
import { policyLines } from "./status.js";
import { resolve as resolveIn } from "./resolve.js";
import { parseArgs, parseHeader, parseNetworks, parseProfile, UsageError } from "./args.js";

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
    profile: "value",
    force: "flag",
  });
  noPositionals(positionals);
  const keyFile = str(opts["key-file"]);
  const input = opts.import === true ? (keyFile === undefined ? await readStdin() : readFileSync(keyFile, "utf8")) : undefined;
  const info = await initWallet(home, {
    import: opts.import === true,
    force: opts.force === true,
    profile: parseProfile(opts.profile),
    networks: parseNetworks(opts.networks),
    input,
  });
  if (info.evm !== undefined) out(`evm: ${info.evm}`);
  if (info.svm !== undefined) out(`svm: ${info.svm}`);
  // A repair only fills in a missing policy; do not call a kept one closed.
  const written = new Set(info.policies ?? []);
  for (const name of PROFILE_NAMES) {
    const path = join(profileDir(home, name), POLICY_FILE);
    out(`policy ${name}: ${path} ${written.has(path) ? "(closed: every cap is zero and no host is allowed)" : "(kept as written)"}`);
  }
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
  for (const line of policyLines(home)) out(line);
}

/** @param {string} home @param {string[]} argv */
export async function payCommand(home, argv) {
  const { positionals, opts } = parseArgs(argv, {
    method: "value",
    data: "value",
    header: "multi",
    "idempotency-key": "value",
    testnet: "flag",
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
    profile: opts.testnet === true ? "testnet" : DEFAULT_PROFILE,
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
  const { positionals, opts } = parseArgs(argv, { limit: "value", testnet: "flag" });
  noPositionals(positionals);
  const limit = opts.limit === undefined ? 20 : Number(opts.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new UsageError("--limit needs a positive integer");
  const dir = profileDir(home, opts.testnet === true ? "testnet" : DEFAULT_PROFILE);
  const rows = readRows(dir);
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
  await resolveIn(home, argv, out);
}
