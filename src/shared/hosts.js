// Host allowlist and payTo pin. This module is the matching
// authority: allow entries and request hosts are normalized by the same
// function before comparison, so "API.EXAMPLE.COM.:443" and
// "api.example.com:443" cannot be one thing here and two things in the
// ledger's idempotency scope, which reuses normalizeHost.

import { PolicyError } from "./policy.js";

/** @typedef {import("./types.js").AllowEntry} AllowEntry */

export class HostDenied extends PolicyError {
  /**
   * @param {"host" | "scheme" | "userinfo" | "payTo"} reason
   * @param {string} [message]
   */
  constructor(reason, message) {
    super(message ?? `denied: ${reason}`);
    this.name = "HostDenied";
    this.reason = reason;
  }
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * One trailing dot is the same DNS name (it marks the name absolute), so it is
 * stripped rather than treated as a different host.
 * @param {string} host
 * @returns {string}
 */
function stripDot(host) {
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

/**
 * Canonical `hostname[:port]` for a host string, using URL's own IDN, case and
 * default-port handling instead of a second implementation of it. The default
 * port depends on the scheme, so the caller supplies the request's protocol.
 * @param {string} host e.g. "API.Example.COM.:443"
 * @param {string} protocol the request's protocol, e.g. "https:"
 * @returns {string}
 */
function canon(host, protocol) {
  const u = new URL(`${protocol}//${host}`);
  return stripDot(u.hostname) + (u.port ? `:${u.port}` : "");
}

/** @param {URL} url @returns {string} */
export function normalizeHost(url) {
  return canon(url.host, url.protocol);
}

/** @param {string} raw @param {string} protocol @returns {string | null} */
function canonEntry(raw, protocol) {
  try {
    return canon(raw, protocol);
  } catch {
    return null; // loadPolicy already refused malformed entries; deny if one appears anyway
  }
}

/**
 * @param {URL} url
 * @returns {boolean}
 */
function isLoopback(url) {
  return LOOPBACK.has(stripDot(url.hostname).toLowerCase());
}

/**
 * @param {string} pin
 * @param {string} got
 * @returns {boolean}
 */
function samePayTo(pin, got) {
  // EVM addresses are the same account in any case; base58 is not, so only
  // EVM pins get case folding.
  if (pin.startsWith("0x") || got.startsWith("0x")) return pin.toLowerCase() === got.toLowerCase();
  return pin === got;
}

/**
 * @param {AllowEntry[]} allow
 * @param {URL} url
 * @param {string} payTo the address the 402 asks us to pay
 * @param {string} [network] the resolved network name; entries pinned to another one do not match
 * @returns {AllowEntry}
 */
export function selectAllowEntry(allow, url, payTo, network) {
  // Credentials in a paid URL resolve to the allowlisted host while sending
  // that host the userinfo. Not a host mismatch, but not something to pay.
  if (url.username !== "" || url.password !== "") {
    throw new HostDenied("userinfo", `${url.host} carries credentials in the URL`);
  }
  const loop = isLoopback(url);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loop)) {
    throw new HostDenied("scheme", `${url.protocol}// is not allowed (https only, loopback may use http)`);
  }
  const target = normalizeHost(url);
  // An entry without a network is a v0.1 testnet entry and matches either
  // testnet network; a tagged entry matches only that network. With no
  // requested network only untagged entries match, which is the safe reading.
  const netMatches = (/** @type {AllowEntry} */ e) => e.network === undefined || e.network === network;
  const hostMatches = allow.filter((e) => canonEntry(e.host, url.protocol) === target && netMatches(e));
  if (hostMatches.length === 0) throw new HostDenied("host", `${target} is not in the allowlist for this network`);
  // A pin is binding even if the same host is also listed loose: otherwise
  // appending "api.example.com" would silently disable the pin.
  const pinned = hostMatches.filter((e) => e.payTo !== undefined);
  if (pinned.length === 0) return hostMatches[0];
  const hit = pinned.find((e) => samePayTo(/** @type {string} */ (e.payTo), payTo));
  if (hit === undefined) throw new HostDenied("payTo", `the payTo for ${target} does not match the policy pin`);
  return hit;
}