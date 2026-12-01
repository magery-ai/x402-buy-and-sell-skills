// `resolve` is the only command that writes a `resolved-*` row, and it does so
// under the same lock every pay holds, so a concurrent pay cannot interleave
// with the resolution and double-spend the reservation.
//
// An id lives in one profile in practice, but the same request may have been
// tried in both. Search both, refuse to guess, and resolve under the profile's
// own lock.

import { readRows, resolveRow, withLock } from "../shared/ledger.js";
import { LedgerError, findUnresolved } from "../shared/ledger.js";
import { PROFILE_NAMES, profileDir } from "../shared/profile.js";
import { parseArgs, UsageError } from "./args.js";

/**
 * @param {string} home
 * @param {string[]} argv
 * @param {(line: string) => void} out
 */
export async function resolve(home, argv, out) {
  const { positionals, opts } = parseArgs(argv, { testnet: "flag" });
  const [id, outcome, ...extra] = positionals;
  if (id === undefined || (outcome !== "settled" && outcome !== "failed") || extra.length > 0) {
    throw new UsageError("usage: x402-buy resolve <requestId> <settled|failed> [--testnet]");
  }
  const candidates =
    opts.testnet === true
      ? [{ name: "testnet", dir: profileDir(home, "testnet") }]
      : PROFILE_NAMES.map((name) => ({ name, dir: profileDir(home, name) }));
  const hits = candidates.filter((c) => findUnresolved(readRows(c.dir), id) !== undefined);
  if (hits.length > 1) throw new UsageError(`payment ${id} is unresolved in both profiles; pass --testnet`);
  if (hits.length === 0) throw new LedgerError(`no unresolved payment ${id}; nothing to resolve`);
  await withLock(hits[0].dir, async () => resolveRow(hits[0].dir, id, outcome));
  out(`resolved ${id} as ${outcome} (${hits[0].name})`);
}