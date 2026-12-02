// Facilitator selection for the seller, as a pure decision over the network and
// the environment. Resolved once at wrap time and once at server start, so a
// misconfiguration fails before a buyer can be charged.
//
// The CDP SDK is imported lazily inside facilitatorFor: a testnet seller uses
// x402.org and never loads axios/jose, and the decision tests above stay
// dependency-free. Credentials are read from a 0600 file and are never logged,
// never copied into paid-api/, and never part of the config. PayAI also has an
// anonymous free tier, so its URL without a credentials file is the plain HTTP
// client; only CDP treats a missing file as an error.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { SellConfigError } from "./config.js";
import { isMainnet } from "./networks.js";

export const CDP_FACILITATOR_URL = "https://api.cdp.coinbase.com/platform/v2/x402";
export const PAYAI_FACILITATOR_URL = "https://facilitator.payai.network";
export const TESTNET_FACILITATOR_URL = "https://x402.org/facilitator";
export const CREDENTIALS_FILE = "facilitator.json";

/** @typedef {import("./networks.js").SellNetwork} SellNetwork */
/** @typedef {{kind:"cdp"|"payai", url:string, apiKeyId:string, apiKeySecret:string}|{kind:"http", url:string}} FacilitatorSpec */

/**
 * @param {string} raw
 * @returns {string}
 */
function urlOf(raw) {
  /** @type {URL} */
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new SellConfigError("X402_FACILITATOR_URL is not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SellConfigError("X402_FACILITATOR_URL must be http(s)");
  }
  return url.toString().replace(/\/$/, "");
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * @param {{ network: SellNetwork, env: Record<string, string | undefined>, home?: string }} o
 * @returns {FacilitatorSpec}
 */
export function facilitatorSpec(o) {
  const mainnet = isMainnet(o.network);
  const fallback = mainnet ? CDP_FACILITATOR_URL : TESTNET_FACILITATOR_URL;
  const url = urlOf(o.env.X402_FACILITATOR_URL ?? fallback);
  // x402.org settles testnets only. Refusing it by name at config time is
  // better than a per-payment settle failure that looks like a buyer problem.
  if (mainnet && url === TESTNET_FACILITATOR_URL) {
    throw new SellConfigError(
      `${o.network} is a mainnet network, but ${TESTNET_FACILITATOR_URL} is testnet-only; point X402_FACILITATOR_URL at a mainnet facilitator`,
    );
  }
  // The URL picks the provider, never the file shape: both providers store
  // {apiKeyId, apiKeySecret}, they just sign with different algorithms.
  const kind = url === CDP_FACILITATOR_URL ? "cdp" : url === PAYAI_FACILITATOR_URL ? "payai" : "http";
  if (kind === "http") return { kind, url };
  // PayAI's free tier is 1,000 credits with no account and no key, so a URL
  // with no credentials file is the anonymous client, not a config error.
  // An explicitly configured path that is missing is still an error: that is
  // a typo, and silently switching billing tiers would hide it.
  if (kind === "payai" && o.env.X402_FACILITATOR_CREDENTIALS === undefined) {
    const path = credentialsPath(o.env, o.home);
    if (!existsSync(path)) return { kind: "http", url };
  }
  // CDP has no anonymous tier: a missing file must still fail loudly.
  return { kind, url, ...loadCredentials(credentialsPath(o.env, o.home)) };
}

/**
 * Resolve the credentials file without touching the filesystem: the explicit
 * override wins, otherwise ~/.x402/facilitator.json. Pure so tests never need
 * the real home (os.homedir() ignores HOME on Windows).
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [home]
 * @returns {string}
 */
export function credentialsPath(env = process.env, home = homedir()) {
  return env.X402_FACILITATOR_CREDENTIALS ?? join(home, ".x402", CREDENTIALS_FILE);
}

/**
 * @param {string} [path]
 * @returns {{ apiKeyId: string, apiKeySecret: string }}
 */
export function loadCredentials(path) {
  const file = path ?? credentialsPath();
  /** @type {number} */
  let mode;
  try {
    mode = statSync(file).mode & 0o777;
  } catch (e) {
    throw new SellConfigError(`${file}: cannot read facilitator credentials (${e instanceof Error ? e.message : String(e)})`);
  }
  if (process.platform !== "win32" && (mode & 0o077) !== 0) {
    throw new SellConfigError(`${file}: mode ${mode.toString(8)} is readable by group/other; run chmod 600 ${file}`);
  }
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new SellConfigError(`${file}: not valid JSON`);
  }
  if (!isObject(raw)) throw new SellConfigError(`${file}: credentials must be a JSON object`);
  const unknown = Object.keys(raw).filter((k) => k !== "apiKeyId" && k !== "apiKeySecret");
  if (unknown.length) {
    throw new SellConfigError(`${file}: unknown key(s) ${unknown.join(", ")}; expected apiKeyId and apiKeySecret only`);
  }
  for (const key of ["apiKeyId", "apiKeySecret"]) {
    if (typeof raw[key] !== "string" || raw[key] === "") {
      throw new SellConfigError(`${file}: ${key} must be a non-empty string`);
    }
  }
  return { apiKeyId: /** @type {string} */ (raw.apiKeyId), apiKeySecret: /** @type {string} */ (raw.apiKeySecret) };
}

/**
 * @param {FacilitatorSpec} spec
 * @returns {Promise<import("@x402/core/server").FacilitatorClient>}
 */
export async function facilitatorFor(spec) {
  if (spec.kind === "http") return new HTTPFacilitatorClient({ url: spec.url });
  if (spec.kind === "payai") {
    const { createPayaiClient } = await import("./payai.js");
    return createPayaiClient(spec);
  }
  const { createCdpFacilitatorClient } = await import("@coinbase/cdp-sdk/x402");
  return createCdpFacilitatorClient({ apiKeyId: spec.apiKeyId, apiKeySecret: spec.apiKeySecret, baseUrl: spec.url });
}