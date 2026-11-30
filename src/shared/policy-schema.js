// Policy schema validation, split out of policy.js so each file
// stays inside the 150-line audit limit. Talks about text and shape only:
// loadPolicy owns the filesystem, this owns "is this a policy at all".
// Closed by default and strict about shape: a policy the user did not mean to
// write must fail loudly, because the alternative is spending under limits
// they believe they set.

import { base58 } from "@scure/base";
import { isAddress } from "viem";
import { AmountError, parseUsdc } from "./amount.js";

/** @typedef {import("./types.js").Policy} Policy */
/** @typedef {import("./types.js").AllowEntry} AllowEntry */
/** @typedef {import("./types.js").Micro} Micro */

const KEYS = ["maxPerRequest", "dailyBudget", "dailyCount", "confirmAbove", "allow"];
const AMOUNTS = ["maxPerRequest", "dailyBudget", "confirmAbove"];

export class PolicyError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "PolicyError";
  }
}

/**
 * @param {string} path where the text came from, for the message
 * @param {string} text
 * @returns {Policy}
 */
export function parsePolicy(path, text) {
  /** @type {any} */
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new PolicyError(`${path}: not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PolicyError(`${path}: policy must be a JSON object`);
  }
  const got = Object.keys(raw).sort();
  const want = [...KEYS].sort();
  const extra = got.filter((k) => !want.includes(k));
  const missing = want.filter((k) => !got.includes(k));
  if (extra.length) throw new PolicyError(`${path}: unknown key(s) ${extra.join(", ")}`);
  if (missing.length) throw new PolicyError(`${path}: missing key(s) ${missing.join(", ")}`);

  /** @type {Record<string, Micro>} */
  const amounts = {};
  for (const k of AMOUNTS) {
    try {
      amounts[k] = parseUsdc(raw[k]);
    } catch (e) {
      if (!(e instanceof AmountError)) throw e;
      throw new PolicyError(`${path}: ${k} is not a USDC amount (${e.message})`);
    }
  }
  if (!Number.isInteger(raw.dailyCount) || raw.dailyCount < 0) {
    throw new PolicyError(`${path}: dailyCount must be a non-negative integer`);
  }
  if (amounts.confirmAbove > amounts.maxPerRequest) {
    throw new PolicyError(`${path}: confirmAbove is above maxPerRequest, so approval could never trigger`);
  }
  if (!Array.isArray(raw.allow)) throw new PolicyError(`${path}: allow must be an array`);

  return {
    maxPerRequest: amounts.maxPerRequest,
    dailyBudget: amounts.dailyBudget,
    dailyCount: raw.dailyCount,
    confirmAbove: amounts.confirmAbove,
    allow: raw.allow.map((/** @type {unknown} */ e, /** @type {number} */ i) => allowEntry(path, i, e)),
  };
}

/**
 * @param {string} path
 * @param {number} i
 * @param {unknown} e
 * @returns {AllowEntry}
 */
function allowEntry(path, i, e) {
  const where = `${path}: allow[${i}]`;
  if (typeof e === "string") return { host: checkHost(where, e) };
  if (e === null || typeof e !== "object" || Array.isArray(e)) {
    throw new PolicyError(`${where} must be a host string or {host, payTo}`);
  }
  const { host, payTo, ...rest } = /** @type {Record<string, unknown>} */ (e);
  const extra = Object.keys(rest);
  if (extra.length) throw new PolicyError(`${where} has unknown key(s) ${extra.join(", ")}`);
  if (typeof host !== "string") throw new PolicyError(`${where}.host must be a string`);
  checkHost(where, host);
  if (payTo !== undefined) checkPayTo(where, payTo);
  return payTo === undefined ? { host } : { host, payTo: /** @type {string} */ (payTo) };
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