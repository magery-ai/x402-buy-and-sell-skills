// The signed half of a pay: let the SDK sign, send, read the settlement.
// Nothing here classifies the outcome — `pay.js` owns that, so exit codes have
// exactly one home. The unauthenticated probe and offer read live in
// pay-select.js; this file starts once a signature exists.
//
// Every fetch is `redirect: "manual"`, and the two deadlines mean different
// things: before a signature a timeout is "nothing happened", after one it is
// "unknown".

import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { PolicyError } from "../shared/policy.js";
import { selectAccept, settlement } from "./pay-offer.js";
import { schemeFor } from "./pay-scheme.js";

/** @typedef {import("./pay-record.js").Signed} Signed */
/** @typedef {import("./wallet.js").Wallets} Wallets */
/**
 * What one paid request did, including whether a signature exists: that flag,
 * not the HTTP status, decides between "nothing was paid" and "unknown".
 * @typedef {{
 *   signed: Signed | null,
 *   status: number,
 *   body: string,
 *   settle: { status: string, tx?: string },
 *   error?: unknown,
 *   hookError?: unknown,
 *   selectionError?: unknown
 * }} Sent
 */

/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));

/**
 * @param {{
 *   url: URL, method: string, body?: string, headers?: Record<string, string>,
 *   accept: any, wallets: Wallets, paidMs: number, now: () => Date,
 *   ctx: import("./pay-offer.js").SelectCtx,
 *   beforePayment: (requirements: any) => Promise<void>
 * }} o
 * @returns {Promise<Sent>}
 */
export async function sendPaid(o) {
  /** @type {Signed | null} */
  let signed = null;
  /**
   * The guard's own error: the SDK rewraps an abort as a plain
   * `Error("... Payment creation aborted: <reason>")`, and the exit code needs
   * the class, not the message.
   * @type {unknown}
   */
  let hookError;
  /**
   * A typed refusal from the SDK's own offer filter, so pay() can map it to
   * exit 2 instead of a local failure.
   * @type {unknown}
   */
  let selectionError;
  const client = x402Client.fromConfig({
    // Only the selected chain gets a scheme, so the SDK's own second look at
    // the offer cannot select another one.
    schemes: [{ network: o.accept.network, client: await schemeFor(o.accept.network, o.wallets) }],
    // The guard is the money authority; the SDK's USD cap is off because it
    // rejects before the hook, which would turn a price denial into an
    // unclassified local error. Its asset filter still runs as a second opinion.
    spendControls: { maxAmountPerPayment: false },
    // A selection that fails here must still reach the hook; the guard re-checks it.
    paymentRequirementsSelector: (_version, accepts) => {
      try {
        return selectAccept({ x402Version: 2, accepts }, o.ctx);
      } catch {
        return accepts[0];
      }
    },
  });
  // Every reason the SDK's offer filter refuses is a refusal of the seller's
  // offer, but its error is untyped and then rewrapped: keep one typed denial.
  // TS-private is still an ordinary method at runtime.
  const anyClient = /** @type {any} */ (client);
  const select = anyClient.selectPaymentRequirements.bind(client);
  anyClient.selectPaymentRequirements = (/** @type {any[]} */ ...args) => {
    try {
      return select(...args);
    } catch {
      throw (selectionError = new PolicyError("denied: the paid offer asks for a network, scheme or asset this client cannot pay"));
    }
  };
  client.onBeforePaymentCreation(async (ctx) => {
    try {
      await o.beforePayment(ctx.selectedRequirements);
    } catch (e) {
      hookError = e;
      return { abort: true, reason: msg(e) };
    }
  });
  client.onAfterPaymentCreation(async (ctx) => {
    signed = { at: o.now(), reqs: ctx.selectedRequirements };
  });

  /** @type {(input: any, init?: any) => Promise<Response>} */
  const paidFetch = (input, init) => fetch(input, { ...init, redirect: "manual", signal: AbortSignal.timeout(o.paidMs) });
  const wrapped = wrapFetchWithPayment(paidFetch, client);

  try {
    const response = await wrapped(o.url.href, { method: o.method, body: o.body, headers: o.headers });
    const body = await response.text();
    return {
      signed,
      status: response.status,
      body,
      settle: settlement((name) => response.headers.get(name), response.status),
      hookError,
      selectionError,
    };
  } catch (error) {
    return { signed, status: 0, body: "", settle: { status: "none" }, error, hookError, selectionError };
  }
}
