// The seller controls `extra`, and it is the last place a lever can hide.
// EVM needs the EIP-712 domain; SVM needs the facilitator's fee payer, the
// transaction versions it accepts, and (when its RPC supplied them) a recent
// blockhash. Everything else stays denied: `splits` alone can carve eight
// payees out of `amount` while `payTo` still matches the pin.
//
// The allowlist is per chain family. A key the family does not use is a lever,
// not a harmless extra, so an EVM offer carrying `feePayer` is refused too.

import { base58 } from "@scure/base";

/** @typedef {"evm"|"svm"} Family */

const EVM_SAFE = new Set(["name", "version", "paymentFlow"]);
// feePayer/transactionVersions come from the facilitator's /supported kind;
// recentBlockhash/lastValidBlockHeight only appear when the seller configured
// an RPC. @x402/svm's ExactSvmScheme.enhancePaymentRequirements sets all four.
const SVM_SAFE = new Set(["paymentFlow", "feePayer", "transactionVersions", "recentBlockhash", "lastValidBlockHeight"]);

/**
 * A Solana address is 32 bytes in base58. The SDK would reject anything else
 * later; refusing it here names the field before a signature exists.
 * @param {unknown} value
 * @returns {boolean}
 */
function isPubkey(value) {
  if (typeof value !== "string") return false;
  try {
    return base58.decode(value).length === 32;
  } catch {
    return false;
  }
}

/**
 * The client can build legacy (0) and v0 (1) transactions; an empty list or a
 * version it cannot build means the SDK would sign something else or nothing.
 * @param {unknown} value
 * @returns {boolean}
 */
function isVersionList(value) {
  return Array.isArray(value) && value.length > 0 && value.every((v) => v === 0 || v === 1);
}

/**
 * The SDK accepts a decimal string (what it emits) or a non-negative safe
 * integer, so accept both and nothing else.
 * @param {unknown} value
 * @returns {boolean}
 */
function isBlockHeight(value) {
  if (typeof value === "string") return /^\d+$/.test(value);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The first reason this `extra` is unsafe for the family, or `undefined`.
 * Returns text rather than throwing so guard.js owns the denial class and the
 * module stays a pure decision with no dependency on policy errors.
 * @param {unknown} extra
 * @param {Family} family
 * @returns {string|undefined}
 */
export function extraProblem(extra, family) {
  if (extra === undefined || extra === null) return undefined;
  if (typeof extra !== "object" || Array.isArray(extra)) return "extra is not an object";
  const safe = family === "svm" ? SVM_SAFE : EVM_SAFE;
  for (const key of Object.keys(extra)) {
    if (!safe.has(key)) return `extra key ${key} is not one this client understands`;
  }
  if (family !== "svm") return undefined;
  const e = /** @type {Record<string, unknown>} */ (extra);
  if ("feePayer" in e && !isPubkey(e.feePayer)) return "extra feePayer is not a 32-byte base58 public key";
  if ("transactionVersions" in e && !isVersionList(e.transactionVersions)) {
    return "extra transactionVersions must be a non-empty subset of [0,1]";
  }
  if ("recentBlockhash" in e && !isPubkey(e.recentBlockhash)) return "extra recentBlockhash is not a 32-byte base58 blockhash";
  if ("lastValidBlockHeight" in e && !isBlockHeight(e.lastValidBlockHeight)) {
    return "extra lastValidBlockHeight must be a non-negative integer";
  }
  return undefined;
}