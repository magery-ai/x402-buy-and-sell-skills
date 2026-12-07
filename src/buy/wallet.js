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
import { POLICY_FILE } from "../shared/policy.js";
import { DEFAULT_PROFILE, PROFILE_NAMES, profileDir } from "../shared/profile.js";
import { familyOf } from "./networks.js";
import { ensureStateDirs, writeClosedPolicies } from "./init-state.js";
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

/**
 * @param {string} home
 * @param {{ import?: boolean, force?: boolean, networks?: import("./networks.js").NetworkName[], input?: string, profile?: import("../shared/profile.js").ProfileName }} [opts]
 * @returns {Promise<WalletInfo & { backup?: string, policies?: string[] }>}
 */
export async function initWallet(home, opts = {}) {
  const networks = opts.networks ?? ["base"];
  const families = new Set(networks.map(familyOf));
  const keysExist = existsSync(join(home, KEYS)) || existsSync(keyPath(home, EVM));
  // A plain init is allowed to fill in a missing profile policy after a human
  // moved v0.1 state aside; it is not allowed to touch existing keys or caps.
  const repair =
    !opts.force && keysExist && !opts.import && PROFILE_NAMES.some((n) => !existsSync(join(profileDir(home, n), POLICY_FILE)));
  if (!opts.force && keysExist && !repair) {
    throw new Error(`wallet exists: ${home} (x402-buy init --force backs up the old keys and replaces them)`);
  }

  /** @type {`0x${string}` | undefined} */
  let evmKey;
  /** @type {{ secret: Uint8Array, address: string } | undefined} */
  let svmKey;

  // Everything that can fail on bad input runs before the first write, so a
  // rejected import leaves no home, no key and no policy behind.
  if (!repair) {
    const input = opts.input?.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
    if (opts.import) {
      if (!input) throw new Error("wallet import: no key given (read one line from stdin or --key-file)");
      if (looksLikeEvmKey(input)) {
        evmKey = parseEvmKey(input);
        if (opts.networks && !families.has("evm")) throw new Error("wallet import: that is an EVM key, which --networks does not include");
      } else {
        svmKey = await parseSvmSecret(input);
        if (opts.networks && !families.has("svm")) throw new Error("wallet import: that is a Solana key, which --networks does not include");
      }
    } else {
      if (families.has("evm")) evmKey = generatePrivateKey();
      if (families.has("svm")) svmKey = await generateSvm();
    }
    if (evmKey === undefined && svmKey === undefined) throw new Error("wallet init: no known network requested (base, solana, base-sepolia, solana-devnet)");
  }

  try {
    ensureStateDirs(home);
  } catch (e) {
    throw new Error(`wallet init: cannot create ${join(home, KEYS)}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const backup = opts.force && existsSync(join(home, KEYS)) ? backupKeys(home) : undefined;

  const policies = writeClosedPolicies(home, opts.force === true, opts.profile ?? DEFAULT_PROFILE);
  if (evmKey !== undefined) writeSecret(keyPath(home, EVM), `${evmKey}\n`);
  if (svmKey !== undefined) writeSecret(keyPath(home, SVM), `${base58.encode(svmKey.secret)}\n`);

  /** @type {WalletInfo & { backup?: string, policies?: string[] }} */
  const info = repair ? await addresses(home) : {};
  info.policies = policies;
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