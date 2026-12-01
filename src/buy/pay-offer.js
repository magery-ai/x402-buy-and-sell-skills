// Offer decoding, selection, and settlement status.
// The wire format is the SDK's: the declaration and the settlement result are
// both read through the SDK's own reader, so this file spells no header name
// and no base64. Selection is ours, because "accepts[0]" is the seller's
// choice, not the buyer's: a network in this profile, `exact`, the USDC
// contract for that chain, an integer atomic amount, and an allow entry for
// this host, payTo pin and network. Anything else is a denial that names its
// reason, because an agent cannot act on "denied".

import { x402Client, x402HTTPClient } from "@x402/fetch";
import { selectAllowEntry } from "../shared/hosts.js";
import { PolicyError } from "../shared/policy.js";
import { NETWORKS, networkName, profileMismatch, profileOfNetwork } from "./networks.js";

export { NETWORKS, networkName };

// Reading a 402 needs no registered scheme, but the SDK exposes its reader as
// a method, so one throwaway instance does the decoding.
const reader = new x402HTTPClient(new x402Client());

/**
 * @param {(name: string) => string | null} getHeader
 * @param {unknown} body the 402 body, only consulted for a v1 server
 * @returns {any}
 */
export function readOffer(getHeader, body) {
  return reader.getPaymentRequiredResponse(getHeader, body);
}

/**
 * The settlement status is the SDK's verdict, not ours; the transaction is
 * what the ledger keeps.
 * @param {(name: string) => string | null} getHeader
 * @param {number} status
 * @returns {{ status: string, tx?: string }}
 */
export function settlement(getHeader, status) {
  const parsed = reader.parsePaymentResult({ status, getHeader, body: undefined });
  const header = parsed.header;
  const tx = header && "success" in header ? header.transaction : undefined;
  return tx === undefined ? { status: parsed.paymentStatus } : { status: parsed.paymentStatus, tx };
}

/**
 * Atomic units, not a decimal string: a seller that advertises "0.01" is
 * advertising 0.01 atomic units, and rounding someone's price is not our call.
 * @param {unknown} amount
 * @returns {bigint}
 */
export function microOf(amount) {
  if (typeof amount !== "string" || !/^\d+$/.test(amount)) {
    throw new PolicyError(`denied: the offered amount ${JSON.stringify(amount)} is not an integer amount in atomic units`);
  }
  return BigInt(amount);
}

/**
 * @typedef {{ policy: import("../shared/types.js").Policy, url: URL, profile: "mainnet"|"testnet" }} SelectCtx
 */

/**
 * @param {any} declaration
 * @param {SelectCtx} ctx
 * @returns {any} the one accept we are willing to pay
 */
export function selectAccept(declaration, ctx) {
  if (declaration?.x402Version !== 2) {
    throw new PolicyError(
      `denied: the seller speaks x402 version ${declaration?.x402Version ?? "(none)"}; this client speaks version 2 only`,
    );
  }
  const accepts = Array.isArray(declaration.accepts) ? declaration.accepts : [];
  /** @type {string[]} */
  const why = [];
  for (const accept of accepts) {
    const caip2 = typeof accept?.network === "string" ? accept.network : String(accept?.network);
    const name = networkName(caip2);
    if (name === undefined) {
      why.push(`${accept?.network} is not an enabled network`);
      continue;
    }
    if (profileOfNetwork(name) !== ctx.profile) {
      why.push(profileMismatch(name, ctx.profile));
      continue;
    }
    try {
      selectAllowEntry(ctx.policy.allow, ctx.url, accept.payTo, name);
    } catch (e) {
      why.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    if (accept.scheme !== "exact") {
      why.push(`scheme ${accept.scheme} on ${accept.network} is not exact`);
      continue;
    }
    if (accept.asset !== NETWORKS[name].usdc) {
      why.push(`asset ${accept.asset} on ${accept.network} is not that chain's USDC`);
      continue;
    }
    microOf(accept.amount);
    return accept;
  }
  throw new PolicyError(
    `no acceptable payment option: ${why.length > 0 ? why.join("; ") : "the seller offered nothing"}`,
  );
}