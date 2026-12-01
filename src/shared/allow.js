// Allow-entry validation: the shape half of the policy file, kept out of
// policy-schema.js so both stay inside the audit limit.
//
// A host may pin the payment address and, since 0.2, the network. Mainnet
// entries must name it: the profile has no v0.1 policies to stay compatible
// with, and "any network" would let a host approved for Base be paid on
// Solana. Testnet entries may omit it, which keeps a hand-moved v0.1 policy
// loading unchanged.

import { base58 } from "@scure/base";
import { isAddress } from "viem";
import { NETWORK_NAMES, profileOfNetwork } from "../buy/networks.js";
import { PolicyError } from "./policy-error.js";

/** @typedef {import("./types.js").AllowEntry} AllowEntry */

/**
 * @param {string} path
 * @param {number} i
 * @param {"mainnet"|"testnet"} profile
 * @param {unknown} e
 * @returns {AllowEntry}
 */
export function parseAllowEntry(path, i, profile, e) {
  const where = `${path}: allow[${i}]`;
  if (typeof e === "string") {
    checkNetwork(where, undefined, profile);
    return { host: checkHost(where, e) };
  }
  if (e === null || typeof e !== "object" || Array.isArray(e)) {
    throw new PolicyError(`${where} must be a host string or {host, payTo, network}`);
  }
  const { host, payTo, network, ...rest } = /** @type {Record<string, unknown>} */ (e);
  const extra = Object.keys(rest);
  if (extra.length) throw new PolicyError(`${where} has unknown key(s) ${extra.join(", ")}`);
  if (typeof host !== "string") throw new PolicyError(`${where}.host must be a string`);
  checkHost(where, host);
  if (payTo !== undefined) checkPayTo(where, payTo);
  const net = checkNetwork(where, network, profile);
  return {
    host,
    ...(payTo === undefined ? {} : { payTo: /** @type {string} */ (payTo) }),
    ...(net === undefined ? {} : { network: net }),
  };
}

/**
 * @param {string} where
 * @param {unknown} network
 * @param {"mainnet"|"testnet"} profile
 * @returns {import("../buy/networks.js").NetworkName | undefined}
 */
function checkNetwork(where, network, profile) {
  if (network === undefined) {
    if (profile === "mainnet") {
      throw new PolicyError(`${where}.network is required in the mainnet profile (name base or solana)`);
    }
    return undefined;
  }
  if (typeof network !== "string" || !NETWORK_NAMES.includes(/** @type {any} */ (network))) {
    throw new PolicyError(`${where}.network ${JSON.stringify(network)} is not one of ${NETWORK_NAMES.join(", ")}`);
  }
  if (profileOfNetwork(/** @type {import("../buy/networks.js").NetworkName} */ (network)) !== profile) {
    throw new PolicyError(`${where}.network ${network} is not a ${profile} network`);
  }
  return /** @type {import("../buy/networks.js").NetworkName} */ (network);
}

/**
 * A host is a host, not a URL: no scheme, path, userinfo, query or whitespace.
 * Case, trailing dot and explicit port are accepted here and normalized at
 * comparison time, so validation and matching cannot disagree
 * about which entries are legal.
 * @param {string} where
 * @param {string} host
 * @returns {string}
 */
function checkHost(where, host) {
  if (host === "" || /[\s/?#@\\]/.test(host)) throw new PolicyError(`${where}: ${JSON.stringify(host)} is not a bare host`);
  /** @type {URL} */
  let url;
  try {
    url = new URL(`https://${host}`);
  } catch {
    throw new PolicyError(`${where}: ${JSON.stringify(host)} is not a valid host`);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    throw new PolicyError(`${where}: ${JSON.stringify(host)} is not a bare host`);
  }
  return host;
}

/**
 * EVM pins must pass their EIP-55 checksum; anything else must be a 32-byte
 * base58 key. A pin that cannot match is loud now rather than a silent deny
 * after a payment attempt.
 * @param {string} where
 * @param {unknown} payTo
 * @returns {void}
 */
function checkPayTo(where, payTo) {
  if (typeof payTo !== "string") throw new PolicyError(`${where}.payTo must be a string`);
  if (payTo.startsWith("0x")) {
    if (!isAddress(payTo)) throw new PolicyError(`${where}.payTo is not a valid EVM address`);
    return;
  }
  /** @type {Uint8Array} */
  let bytes;
  try {
    bytes = base58.decode(payTo);
  } catch {
    throw new PolicyError(`${where}.payTo is not valid base58`);
  }
  if (bytes.length !== 32) throw new PolicyError(`${where}.payTo must be a 32-byte base58 public key`);
}