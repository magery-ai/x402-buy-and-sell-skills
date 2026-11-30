// Request identity. Split out of ledger.js because the ledger,
// the retry guard and the idempotency scope all need the same hash, and three
// implementations of "what is the same request" is how double payments start.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { normalizeHost } from "./hosts.js";

/**
 * sha256 of the request body; the empty-body hash for GET/HEAD.
 * @param {string} [body]
 * @returns {string}
 */
export function bodyHash(body) {
  return `sha256:${createHash("sha256").update(body ?? "").digest("hex")}`;
}

/**
 * sha256 over method, normalized URL, body and the caller's **explicit**
 * headers. Transport headers (User-Agent, Accept-Encoding, Host) are never
 * passed in, so they cannot defeat replay detection; a changed Authorization
 * is a different resource and gets a different id.
 * @param {string} method
 * @param {URL} url
 * @param {string} [body]
 * @param {Record<string, string>} [explicitHeaders]
 * @returns {string}
 */
export function requestId(method, url, body, explicitHeaders) {
  const headers = Object.entries(explicitHeaders ?? {})
    .map(([name, value]) => `${name.toLowerCase()}:${String(value).trim()}`)
    .sort()
    .join("\n");
  const host = normalizeHost(url);
  const canonical = [method.toUpperCase(), `${url.protocol}//${host}${url.pathname}${url.search}`, bodyHash(body), headers].join("\n");
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

/**
 * Cached response bodies live under cache/<hex>.json, so both a replay row and
 * an idempotency row can find one file.
 * @param {string} home
 * @param {string} requestId
 * @returns {string}
 */
export function cachePath(home, requestId) {
  return join(home, "cache", `${requestId.slice("sha256:".length)}.json`);
}