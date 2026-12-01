// @ts-check
// PayAI facilitator auth. PayAI signs an EdDSA (Ed25519) JWT per request,
// unlike CDP's ES256 SDK. Kept in its own module and imported lazily from
// cdp.js so a testnet seller never loads it.
//
// The secret is base64 PKCS#8 DER. It never leaves this file: not in an error
// message, not in argv, not in the generated project.

import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { SellConfigError } from "./config.js";

const PREFIX = "payai_sk_";
const ISSUER = "payai-merchant";
// PayAI accepts a short window; a fresh token per HTTP call keeps clock skew
// from being able to expire a token between verify and settle.
const TTL_SECONDS = 120;

/** @typedef {import("node:crypto").KeyObject} KeyObject */

/**
 * @param {unknown} value
 * @returns {string}
 */
function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/**
 * Decode the credentials secret into an Ed25519 key. The dashboard and the
 * agent API return the same bytes, but only the dashboard may prefix them.
 * @param {string} secret
 * @returns {KeyObject}
 */
function privateKeyFrom(secret) {
  const bare = secret.trim().replace(PREFIX, "");
  /** @type {KeyObject} */
  let key;
  try {
    key = createPrivateKey({ key: Buffer.from(bare, "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new SellConfigError("PayAI apiKeySecret is not a base64 PKCS#8 Ed25519 key");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new SellConfigError("PayAI apiKeySecret is not a base64 PKCS#8 Ed25519 key");
  }
  return key;
}

/**
 * Mint one JWT. `now` and `jti` are injectable so a test can pin the bytes.
 * @param {{ apiKeyId: string, apiKeySecret: string, now?: number, jti?: string }} o
 * @returns {string}
 */
export function payaiJwt(o) {
  const iat = Math.floor((o.now ?? Date.now()) / 1000);
  const header = { alg: "EdDSA", typ: "JWT", kid: o.apiKeyId };
  const payload = { sub: o.apiKeyId, iss: ISSUER, iat, exp: iat + TTL_SECONDS, jti: o.jti ?? randomUUID() };
  const signing = `${b64url(header)}.${b64url(payload)}`;
  return `${signing}.${sign(null, Buffer.from(signing), privateKeyFrom(o.apiKeySecret)).toString("base64url")}`;
}

/**
 * The per-call hook HTTPFacilitatorClient expects: one fresh token per call,
 * keyed by facilitator path because a flat object is a hard error there.
 * @param {{ apiKeyId: string, apiKeySecret: string, now?: () => number }} o
 * @returns {() => Promise<{ verify: Record<string, string>, settle: Record<string, string>, supported: Record<string, string> }>}
 */
export function createPayaiAuth(o) {
  return async () => {
    const headers = { Authorization: `Bearer ${payaiJwt({ ...o, now: o.now?.() })}` };
    return { verify: headers, settle: headers, supported: headers };
  };
}

/**
 * @param {{ url: string, apiKeyId: string, apiKeySecret: string }} o
 * @returns {HTTPFacilitatorClient}
 */
export function createPayaiClient(o) {
  return new HTTPFacilitatorClient({ url: o.url, createAuthHeaders: createPayaiAuth(o) });
}