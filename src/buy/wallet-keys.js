// Key parsing, derivation and generation. No filesystem calls:
// initWallet validates an import here before ~/.x402 exists, so a bad key can
// never leave state behind.
//
// A Solana secret is three different things in the wild, so the file format is
// fixed rather than guessed: 64 bytes, seed ‖ public key, base58. A 64-byte
// input is never truncated to its seed, and its public half must match what the
// seed derives — a hand-edited secret must not produce a wallet that signs with
// one key and reports another address.

import { base58 } from "@scure/base";
import { createKeyPairFromBytes, createKeyPairFromPrivateKeyBytes, generateKeyPair, getAddressFromPublicKey } from "@solana/kit";

const EVM_KEY = /^(?:0x)?([0-9a-fA-F]{64})$/;

/** @param {string} input @returns {boolean} */
export function looksLikeEvmKey(input) {
  return EVM_KEY.test(input);
}

/** @param {string} input @returns {`0x${string}`} */
export function parseEvmKey(input) {
  const m = EVM_KEY.exec(input);
  if (!m) throw new Error("wallet import: not an EVM key (expected 0x + 64 hex, the prefix optional)");
  return /** @type {`0x${string}`} */ (`0x${m[1].toLowerCase()}`);
}

/**
 * @param {string} input
 * @returns {Uint8Array}
 */
function decode(input) {
  if (input.startsWith("[")) {
    /** @type {unknown} */
    let arr;
    try {
      arr = JSON.parse(input);
    } catch {
      throw new Error("wallet import: the JSON key file is not valid JSON");
    }
    if (!Array.isArray(arr) || !arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      throw new Error("wallet import: the JSON key file must be a list of byte values");
    }
    return Uint8Array.from(/** @type {number[]} */ (arr));
  }
  try {
    return base58.decode(input);
  } catch {
    throw new Error("wallet import: not a private key (expected 0x+64 hex, base58 32/64 bytes, or a JSON array)");
  }
}

/** @param {CryptoKey} key @returns {Promise<Uint8Array>} */
async function rawPublic(key) {
  return new Uint8Array(await crypto.subtle.exportKey("raw", key));
}

/**
 * @param {Uint8Array} seed
 * @returns {Promise<{ secret: Uint8Array, address: string }>}
 */
export async function svmFromSeed(seed) {
  const kp = await createKeyPairFromPrivateKeyBytes(seed, true);
  const pub = await rawPublic(kp.publicKey);
  return { secret: new Uint8Array([...seed, ...pub]), address: await getAddressFromPublicKey(kp.publicKey) };
}

/**
 * @param {string} input one line, already trimmed
 * @returns {Promise<{ secret: Uint8Array, address: string }>}
 */
export async function parseSvmSecret(input) {
  const bytes = decode(input);
  if (bytes.length === 32) return svmFromSeed(bytes);
  if (bytes.length !== 64) throw new Error(`wallet import: an SVM secret must be 32 or 64 bytes, got ${bytes.length}`);
  /** @type {CryptoKeyPair} */
  let kp;
  try {
    // kit rejects a public half that does not belong to the private half.
    kp = await createKeyPairFromBytes(bytes, true);
  } catch {
    throw new Error("wallet import: the 64-byte secret's public key does not match its private key");
  }
  return { secret: bytes, address: await getAddressFromPublicKey(kp.publicKey) };
}

/** @returns {Promise<{ secret: Uint8Array, address: string }>} */
export async function generateSvm() {
  const kp = await generateKeyPair(true);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  // An Ed25519 PKCS#8 key ends with its 32-byte seed; the rest is the algorithm
  // identifier. Appending the public key gives the 64-byte on-disk form.
  const seed = pkcs8.slice(-32);
  const pub = await rawPublic(kp.publicKey);
  return { secret: new Uint8Array([...seed, ...pub]), address: await getAddressFromPublicKey(kp.publicKey) };
}