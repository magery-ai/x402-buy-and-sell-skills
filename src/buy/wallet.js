// Wallet state: the two key files and the one place that turns
// them into addresses or signing material. Keys are 0600 in a 0700 directory.
//
// init writes a *closed* policy and can only rewrite a closed one: no setup path
// widens a cap. --force copies the old keys aside first: overwriting a key that
// may hold funds without a copy has no upside.

import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { base58 } from "@scure/base";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { POLICY_FILE, POLICY_MODE, closedPolicy, policyToJson } from "../shared/policy.js";
import { generateSvm, looksLikeEvmKey, parseEvmKey, parseSvmSecret } from "./wallet-keys.js";

/** Addresses only: what `status` prints. @typedef {{ evm?: `0x${string}`, svm?: string }} WalletInfo */
/**
 * Signing material for `pay`; the public type is address-shaped but `pay`
 * needs keys, so each entry carries both.
 * @typedef {{
 *   evm?: { privateKey: `0x${string}`, address: `0x${string}` },
 *   svm?: { secret: Uint8Array, address: string }
 * }} Wallets
 */

const KEYS = "keys";
const EVM = "evm.key";
const SVM = "svm.key";

/** @param {string} home @param {string} name @returns {string} */
const keyPath = (home, name) => join(home, KEYS, name);

/** tmp + rename: a half-written key never appears under its final name. chmod
 *  after the write because umask can only clear bits.
 *  @param {string} path @param {string | Uint8Array} data */
function writeSecret(path, data) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/** @param {string} home @returns {string} */
function backupKeys(home) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  let dest = join(home, `keys.backup-${stamp}`);
  for (let i = 2; existsSync(dest); i++) dest = join(home, `keys.backup-${stamp}-${i}`);
  mkdirSync(dest, { mode: 0o700 });
  chmodSync(dest, 0o700);
  for (const name of readdirSync(join(home, KEYS))) {
    const src = join(home, KEYS, name);
    if (statSync(src).isFile()) writeSecret(join(dest, name), readFileSync(src));
  }
  return dest;
}

/** @param {string} home @returns {void} */
function writeClosedPolicy(home) {
  const path = join(home, POLICY_FILE);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, policyToJson(closedPolicy()), { mode: 0o600 });
  renameSync(tmp, path); // replaces a 0444 file without needing write permission on it
  chmodSync(path, POLICY_MODE);
}

/**
 * @param {string} home
 * @param {{ import?: boolean, force?: boolean, networks?: ("base-sepolia"|"solana-devnet")[], input?: string }} [opts]
 * @returns {Promise<WalletInfo & { backup?: string }>}
 */
export async function initWallet(home, opts = {}) {
  const networks = opts.networks ?? ["base-sepolia"];
  /** @type {`0x${string}` | undefined} */
  let evmKey;
  /** @type {{ secret: Uint8Array, address: string } | undefined} */
  let svmKey;

  // Everything that can fail on bad input runs before the first write, so a
  // rejected import leaves no home, no key and no policy behind.
  const input = opts.input?.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  if (opts.import) {
    if (!input) throw new Error("wallet import: no key given (read one line from stdin or --key-file)");
    if (looksLikeEvmKey(input)) {
      evmKey = parseEvmKey(input);
      if (opts.networks && !opts.networks.includes("base-sepolia")) throw new Error("wallet import: that is an EVM key, which --networks does not include");
    } else {
      svmKey = await parseSvmSecret(input);
      if (opts.networks && !opts.networks.includes("solana-devnet")) throw new Error("wallet import: that is a Solana key, which --networks does not include");
    }
  } else {
    if (networks.includes("base-sepolia")) evmKey = generatePrivateKey();
    if (networks.includes("solana-devnet")) svmKey = await generateSvm();
  }
  if (evmKey === undefined && svmKey === undefined) throw new Error("wallet init: no known network requested (base-sepolia, solana-devnet)");

  if (!opts.force && (existsSync(join(home, KEYS)) || existsSync(keyPath(home, EVM)))) {
    throw new Error(`wallet exists: ${home} (x402-buy init --force backs up the old keys and replaces them)`);
  }

  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    // An existing ~/.x402 from `mkdir -p` is 0755; tighten it, but never loosen
    // a directory a human deliberately made more restrictive.
    if ((statSync(home).mode & 0o077) !== 0) chmodSync(home, 0o700);
    mkdirSync(join(home, KEYS), { recursive: true, mode: 0o700 });
  } catch (e) {
    throw new Error(`wallet init: cannot create ${join(home, KEYS)}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const backup = opts.force && existsSync(join(home, KEYS)) ? backupKeys(home) : undefined;

  writeClosedPolicy(home);
  if (evmKey !== undefined) writeSecret(keyPath(home, EVM), `${evmKey}\n`);
  if (svmKey !== undefined) writeSecret(keyPath(home, SVM), `${base58.encode(svmKey.secret)}\n`);

  /** @type {WalletInfo & { backup?: string }} */
  const info = {};
  if (evmKey !== undefined) info.evm = privateKeyToAccount(evmKey).address;
  if (svmKey !== undefined) info.svm = svmKey.address;
  if (backup !== undefined) info.backup = backup;
  return info;
}

/** @param {string} home @returns {Promise<Wallets>} */
export async function loadWallets(home) {
  const evmPath = keyPath(home, EVM);
  const svmPath = keyPath(home, SVM);
  const hasEvm = existsSync(evmPath);
  const hasSvm = existsSync(svmPath);
  if (!hasEvm && !hasSvm) throw new Error("no wallet; run x402-buy init");
  /** @type {Wallets} */
  const out = {};
  if (hasEvm) {
    const privateKey = parseEvmKey(readFileSync(evmPath, "utf8").trim());
    out.evm = { privateKey, address: privateKeyToAccount(privateKey).address };
  }
  if (hasSvm) out.svm = await parseSvmSecret(readFileSync(svmPath, "utf8").trim());
  return out;
}

/**
 * @param {string} home
 * @returns {Promise<WalletInfo>}
 */
export async function addresses(home) {
  const wallets = await loadWallets(home);
  /** @type {WalletInfo} */
  const out = {};
  if (wallets.evm) out.evm = wallets.evm.address;
  if (wallets.svm) out.svm = wallets.svm.address;
  return out;
}