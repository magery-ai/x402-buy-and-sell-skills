// The pay flow. One lock, one request id, one ledger row.
//
// Nothing is `paid` without the rail's settlement header — a 200 is not money.
// Once a signature exists an outcome can no longer be "nothing happened":
// timeout, dropped socket and failed settlement are all `unknown`, because the
// alternative is a retry that pays twice. The spend decision lives in `guard`;
// this file decides only what an outcome means.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeHost } from "../shared/hosts.js";
import { POLICY_FILE, PolicyError, loadPolicy } from "../shared/policy.js";
import { DEFAULT_PROFILE, assertNoLegacyLayout, profileDir } from "../shared/profile.js";
import { appendRow, bodyHash, findByIdempotency, findReplay, readRows, requestId, withLock } from "../shared/ledger.js";
import { loadWallets } from "./wallet.js";
import { NETWORKS, labelOf } from "./networks.js";
import { OutcomeUnknown, RemoteFailed } from "./pay-errors.js";
import { ApprovalDenied, guard, ttyConfirm } from "./guard.js";
import { replay, rowOf, saveBody, signedRow } from "./pay-record.js";
import { probe, readAndSelect } from "./pay-select.js";
import { sendPaid } from "./pay-send.js";

export { NETWORKS, OutcomeUnknown, RemoteFailed };

/** @typedef {import("./pay-record.js").PayResult} PayResult */
/** @typedef {import("./pay-record.js").Scope} Scope */
/**
 * @typedef {{
 *   url: string, method?: string, body?: string,
 *   headers?: Record<string, string>, idempotencyKey?: string,
 *   home?: string, profile?: import("../shared/profile.js").ProfileName,
 *   now?: () => Date,
 *   timeouts?: { probeMs?: number, paidMs?: number },
 *   confirm?: (amount: bigint) => Promise<boolean>
 * }} PayOptions
 */

/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));

/** Statuses that stand for a purchase: a settled row or a live reservation. */
const KNOWN = new Set(["settled", "unknown", "resolved-settled"]);

/** @param {PayOptions} opts @returns {Promise<PayResult>} */
export async function pay(opts) {
  const home = opts.home ?? join(homedir(), ".x402");
  const profile = opts.profile ?? DEFAULT_PROFILE;
  const dir = profileDir(home, profile);
  const now = opts.now ?? (() => new Date());
  const method = (opts.method ?? "GET").toUpperCase();
  const url = new URL(opts.url);
  const host = normalizeHost(url);
  const path = `${url.pathname}${url.search}`;
  const hash = bodyHash(opts.body);
  const probeMs = opts.timeouts?.probeMs ?? 30_000;
  const paidMs = opts.timeouts?.paidMs ?? 60_000;
  const scope = /** @type {Scope} */ ({
    host, url: url.href, path, method, bodyHash: hash,
    requestId: requestId(method, url, opts.body, opts.headers), idempotencyKey: opts.idempotencyKey ?? "",
  });

  // A missing policy or key is a setup problem the owner fixes, not a denial.
  assertNoLegacyLayout(home);
  if (!existsSync(join(dir, POLICY_FILE))) throw new Error(`no ${profile} policy at ${join(dir, POLICY_FILE)}; run x402-buy init`);
  const policy = loadPolicy(dir, profile);
  const wallets = await loadWallets(home);
  const ctx = { policy, url, profile };

  return withLock(dir, async () => {
    /** A denial is recorded where it was decided, then rethrown. @param {unknown} e @returns {PolicyError} */
    const deny = (e) => {
      appendRow(dir, rowOf(scope, now(), "denied"));
      return e instanceof PolicyError ? e : new PolicyError(`denied: the seller's offer could not be read (${msg(e)})`);
    };

    // The retry guard and the caller's idempotency key are checked before the
    // probe: a replay must not even ask the seller again.
    const rows = readRows(dir);
    const known =
      scope.idempotencyKey === ""
        ? findReplay(rows, scope.requestId, now())
        : findByIdempotency(rows, { host, method, path, bodyHash: hash, key: scope.idempotencyKey }, now());
    if (known !== undefined && KNOWN.has(known.status)) return replay(dir, known);

    // One gate object per call, built from the requirements being checked: the
    // prompt must show the payTo the hook is about to sign, never the probe's.
    /** @param {any} requirements @param {"preflight" | "hook"} surface */
    const gate = (requirements, surface) => ({
      policy, rows, now: now(), url, surface, profile,
      confirm: opts.confirm ?? ((amount) => ttyConfirm(amount, host, requirements.payTo, labelOf(requirements.network), path)),
    });

    const init = { method, body: opts.body, headers: opts.headers };
    const res = await probe(url, init, probeMs);
    if (res.status !== 402) return { status: res.status, body: await res.text(), paid: false, replay: false };

    /** @type {any} */
    let accept;
    try {
      accept = await readAndSelect(res, ctx);
      await guard(accept, gate(accept, "preflight"));
    } catch (e) {
      throw deny(e);
    }

    const sent = await sendPaid({
      url, ...init, accept, wallets, paidMs, now, ctx,
      beforePayment: (requirements) => guard(requirements, gate(requirements, "hook")),
    });
    if (sent.error !== undefined) {
      if (sent.hookError instanceof ApprovalDenied) {
        appendRow(dir, rowOf(scope, now(), "aborted"));
        throw sent.hookError;
      }
      if (sent.hookError instanceof PolicyError) throw deny(sent.hookError);
      if (sent.signed === null) {
        if (sent.selectionError instanceof PolicyError) throw deny(sent.selectionError);
        if (sent.error instanceof PolicyError) throw deny(sent.error);
        throw sent.error;
      }
      appendRow(dir, signedRow(scope, sent.signed, "unknown"));
      throw new OutcomeUnknown(`payment outcome unknown: ${msg(sent.error)}; run x402-buy resolve ${scope.requestId}`);
    }

    const s = sent.signed;
    // The seller stopped asking on its second look: nothing was signed, so
    // nothing is owed and the body is just the resource.
    if (s === null) return { status: sent.status, body: sent.body, paid: false, replay: false };

    if (sent.settle.status !== "settled") {
      appendRow(dir, signedRow(scope, s, "unknown"));
      throw new OutcomeUnknown(
        `payment outcome unknown: the rail reported ${sent.settle.status}; run x402-buy resolve ${scope.requestId}`,
        { status: sent.status, body: sent.body },
      );
    }
    appendRow(dir, signedRow(scope, s, "settled", sent.settle.tx));
    if (sent.status < 200 || sent.status > 299) throw new RemoteFailed(sent.status, sent.body, sent.settle.tx);

    saveBody(dir, scope, now(), sent.body);
    return {
      status: sent.status,
      body: sent.body,
      paid: true,
      replay: false,
      ...(sent.settle.tx === undefined ? {} : { tx: sent.settle.tx }),
    };
  });
}