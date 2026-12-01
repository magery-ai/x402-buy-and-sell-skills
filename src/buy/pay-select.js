// The pre-signature half of a pay: the probe and the offer it answers with.
// Split out of pay-send.js so both stay inside the audit limit; `pay.js` owns
// the order of these calls and the exit code, this file owns the two
// unauthenticated reads.

import { MAX_CONTROL_PLANE_RESPONSE_BYTES, readLimitedText } from "@x402/core/http";
import { readOffer, selectAccept } from "./pay-offer.js";

/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));

/** @param {number} ms @returns {string} */
const duration = (ms) => (ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`);

/**
 * @param {URL} url @param {RequestInit} init @param {number} ms
 * @returns {Promise<Response>}
 */
export async function probe(url, init, ms) {
  try {
    return await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(ms) });
  } catch (e) {
    throw new Error(`probe failed after ${duration(ms)}; nothing was paid (${msg(e)})`);
  }
}

/**
 * @param {Response} response a 402
 * @param {import("./pay-offer.js").SelectCtx} ctx
 * @returns {Promise<any>} the one accept we are willing to pay
 */
export async function readAndSelect(response, ctx) {
  const text = await readLimitedText(response, MAX_CONTROL_PLANE_RESPONSE_BYTES);
  /** @type {unknown} */
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return selectAccept(readOffer((name) => response.headers.get(name), body), ctx);
}