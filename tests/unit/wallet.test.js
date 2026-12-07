// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { base58 } from "@scure/base";
import { privateKeyToAccount } from "viem/accounts";
import { createKeyPairFromPrivateKeyBytes, createKeyPairSignerFromBytes, getAddressFromPublicKey } from "@solana/kit";
import { makeHome } from "../helpers/tmp-home.js";
import { POLICY_FILE, POLICY_MODE, closedPolicy, loadPolicy } from "../../src/shared/policy.js";
import { addresses, initWallet, loadWallets } from "../../src/buy/wallet.js";

/** @param {string} p @returns {number} */
const mode = (p) => statSync(p).mode & 0o777;
/** @param {string} home @param {string} name @returns {string} */
const keyText = (home, name) => readFileSync(join(home, "keys", name), "utf8").trim();
/** @param {string} x @param {string} profile @returns {string} */
const policyPath = (x, profile) => join(x, profile, POLICY_FILE);

const EVM_KEY = `0x${"11".repeat(32)}`;
const SEED = new Uint8Array(32).fill(3);

// Windows has no POSIX modes: docs/security.md documents the key and policy
// modes as advisory there, and ACL-based enforcement is a 0.2 task. These tests
// assert the Unix contract, so they skip rather than accept a weaker value.
const POSIX_MODES =
  process.platform === "win32" && "POSIX modes are advisory on Windows (docs/security.md); ACL enforcement is not implemented";

/** @returns {Promise<{ seed: Uint8Array, pub: Uint8Array, secret: Uint8Array, address: string }>} */
async function svmFixture() {
  const kp = await createKeyPairFromPrivateKeyBytes(SEED, true);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return {
    seed: SEED,
    pub,
    secret: new Uint8Array([...SEED, ...pub]),
    address: await getAddressFromPublicKey(kp.publicKey),
  };
}

test("init writes 0700/0600 keys, a closed 0444 policy per profile, and the matching address", { skip: POSIX_MODES }, async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  try {
    const info = await initWallet(x, { networks: ["base-sepolia"] });

    assert.equal(mode(x), 0o700);
    assert.equal(mode(join(x, "keys")), 0o700);
    assert.equal(mode(join(x, "keys", "evm.key")), 0o600);
    assert.equal(mode(join(x, "mainnet")), 0o700);
    assert.equal(mode(join(x, "testnet")), 0o700);

    const key = keyText(x, "evm.key");
    assert.match(key, /^0x[0-9a-f]{64}$/);
    assert.equal(info.evm, privateKeyToAccount(/** @type {`0x${string}`} */ (key)).address);
    assert.equal(info.svm, undefined);

    for (const profile of /** @type {("mainnet"|"testnet")[]} */ (["mainnet", "testnet"])) {
      assert.equal(mode(policyPath(x, profile)), POLICY_MODE);
      assert.deepEqual(loadPolicy(join(x, profile), profile), closedPolicy());
    }
  } finally {
    await cleanup();
  }
});

test("a second init refuses without force and leaves the key alone", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  try {
    await initWallet(x, { networks: ["base-sepolia"] });
    const before = keyText(x, "evm.key");
    await assert.rejects(initWallet(x, { networks: ["base-sepolia"] }), /wallet exists/);
    assert.equal(keyText(x, "evm.key"), before);
  } finally {
    await cleanup();
  }
});

test("a plain init repairs a missing profile policy and never overwrites an existing one", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  try {
    await initWallet(x, { networks: ["base-sepolia"] });
    const key = keyText(x, "evm.key");

    // A human widened the testnet policy; a repair must leave those caps alone.
    chmodSync(policyPath(x, "testnet"), 0o600);
    const widened = JSON.stringify({
      maxPerRequest: "0.10",
      dailyBudget: "1.00",
      dailyCount: 10,
      confirmAbove: "0.00",
      allow: ["api.example.com"],
    });
    writeFileSync(policyPath(x, "testnet"), widened);
    chmodSync(policyPath(x, "testnet"), POLICY_MODE);

    rmSync(policyPath(x, "mainnet"));
    const info = await initWallet(x, { networks: ["base-sepolia"] });

    assert.deepEqual(loadPolicy(join(x, "mainnet"), "mainnet"), closedPolicy());
    assert.equal(readFileSync(policyPath(x, "testnet"), "utf8"), widened);
    assert.equal(keyText(x, "evm.key"), key, "repair must not replace keys");
    assert.equal(info.evm, privateKeyToAccount(/** @type {`0x${string}`} */ (key)).address);
  } finally {
    await cleanup();
  }
});

test("force on testnet keeps the mainnet budget and backs up the rewritten policy", { skip: POSIX_MODES }, async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  try {
    await initWallet(x, { networks: ["base"] });
    const widened = JSON.stringify({
      maxPerRequest: "0.25",
      dailyBudget: "5.00",
      dailyCount: 20,
      confirmAbove: "0.05",
      allow: ["api.example.com"],
    });
    chmodSync(policyPath(x, "mainnet"), 0o600);
    writeFileSync(policyPath(x, "mainnet"), widened);
    chmodSync(policyPath(x, "mainnet"), POLICY_MODE);
    const testnetBefore = readFileSync(policyPath(x, "testnet"), "utf8");

    await initWallet(x, { force: true, networks: ["base-sepolia"], profile: "testnet" });

    assert.equal(readFileSync(policyPath(x, "mainnet"), "utf8"), widened, "the other profile's budget must survive");
    assert.deepEqual(loadPolicy(join(x, "testnet"), "testnet"), closedPolicy(), "the selected policy is closed again");
    assert.equal(mode(policyPath(x, "testnet")), POLICY_MODE);
    const backups = readdirSync(join(x, "testnet")).filter((f) => f.startsWith("policy.json.bak-"));
    assert.equal(backups.length, 1, "the rewritten policy is backed up");
    assert.equal(readFileSync(join(x, "testnet", backups[0]), "utf8"), testnetBefore);
    assert.equal(mode(join(x, "testnet", backups[0])), 0o600);
  } finally {
    await cleanup();
  }
});

test("force backs up the old keys, writes a new one, and re-closes the policy", { skip: POSIX_MODES }, async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  try {
    await initWallet(x, { networks: ["base-sepolia"] });
    const oldKey = keyText(x, "evm.key");

    // A human may have widened a policy by hand; --force must not keep it.
    chmodSync(policyPath(x, "mainnet"), 0o600);
    writeFileSync(
      policyPath(x, "mainnet"),
      JSON.stringify({ maxPerRequest: "10.00", dailyBudget: "10.00", dailyCount: 50, confirmAbove: "0.00", allow: ["api.example.com"] }),
    );
    chmodSync(policyPath(x, "mainnet"), POLICY_MODE); // force has to replace a real 0444 file

    const res = await initWallet(x, { force: true, networks: ["base-sepolia"] });
    assert.ok(res.backup, "the backup path is returned so the CLI can print it");
    assert.ok(res.backup.startsWith(join(x, "keys.backup-")), res.backup);
    assert.equal(mode(res.backup), 0o700);
    assert.equal(mode(join(res.backup, "evm.key")), 0o600);
    assert.equal(readFileSync(join(res.backup, "evm.key"), "utf8").trim(), oldKey);

    const newKey = keyText(x, "evm.key");
    assert.notEqual(newKey, oldKey);
    assert.equal(res.evm, privateKeyToAccount(/** @type {`0x${string}`} */ (newKey)).address);

    for (const profile of /** @type {("mainnet"|"testnet")[]} */ (["mainnet", "testnet"])) {
      assert.deepEqual(loadPolicy(join(x, profile), profile), closedPolicy());
      assert.equal(mode(policyPath(x, profile)), POLICY_MODE);
    }
  } finally {
    await cleanup();
  }
});

test("imports an EVM key with or without the prefix and never returns the secret", async () => {
  const { home, cleanup } = await makeHome();
  try {
    const withPrefix = await initWallet(join(home, "a"), { import: true, input: `  "${EVM_KEY}"  ` });
    assert.equal(withPrefix.evm, privateKeyToAccount(/** @type {`0x${string}`} */ (EVM_KEY)).address);
    assert.equal(keyText(join(home, "a"), "evm.key"), EVM_KEY);
    assert.ok(!JSON.stringify(withPrefix).includes(EVM_KEY.slice(2)), "the key must not be echoed");

    const bare = await initWallet(join(home, "b"), { import: true, input: EVM_KEY.slice(2) });
    assert.equal(bare.evm, withPrefix.evm);
    assert.equal(keyText(join(home, "b"), "evm.key"), EVM_KEY);
  } finally {
    await cleanup();
  }
});

test("a rejected import leaves no home, no key and no policy behind", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "never");
  try {
    await assert.rejects(initWallet(x, { import: true, input: "not-a-key" }), /not a .*key/i);
    assert.equal(existsSync(x), false);
  } finally {
    await cleanup();
  }
});

test("loadWallets explains the first run instead of guessing", async () => {
  const { home, cleanup } = await makeHome();
  try {
    await assert.rejects(loadWallets(home), /no wallet; run x402-buy init/);
    await assert.rejects(addresses(home), /no wallet; run x402-buy init/);
  } finally {
    await cleanup();
  }
});

test("solana-devnet init writes a 64-byte secret and no EVM key", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "svm");
  try {
    const info = await initWallet(x, { networks: ["solana-devnet"] });
    const bytes = base58.decode(keyText(x, "svm.key"));
    assert.equal(bytes.length, 64);
    const signer = await createKeyPairSignerFromBytes(bytes);
    assert.equal(info.svm, signer.address);
    assert.equal(info.evm, undefined);
    assert.equal(existsSync(join(x, "keys", "evm.key")), false);
    assert.deepEqual(await addresses(x), { svm: signer.address });
  } finally {
    await cleanup();
  }
});

test("a 32-byte seed import is stored as seed ‖ pubkey and keeps its address", async () => {
  const { home, cleanup } = await makeHome();
  const f = await svmFixture();
  const x = join(home, "seed");
  try {
    const info = await initWallet(x, { import: true, input: base58.encode(f.seed) });
    const bytes = base58.decode(keyText(x, "svm.key"));
    assert.equal(bytes.length, 64);
    assert.deepEqual([...bytes.slice(0, 32)], [...f.seed]);
    assert.deepEqual([...bytes.slice(32)], [...f.pub]);
    assert.equal(info.svm, f.address);
  } finally {
    await cleanup();
  }
});

test("a 64-byte secret import preserves the address and is not truncated", async () => {
  const { home, cleanup } = await makeHome();
  const f = await svmFixture();
  const x = join(home, "secret");
  try {
    const info = await initWallet(x, { import: true, input: base58.encode(f.secret) });
    assert.equal(info.svm, f.address);
    assert.deepEqual([...base58.decode(keyText(x, "svm.key"))], [...f.secret]);
  } finally {
    await cleanup();
  }
});

test("a 64-byte secret whose public half is altered is rejected, not repaired", async () => {
  const { home, cleanup } = await makeHome();
  const f = await svmFixture();
  const x = join(home, "bad");
  const bad = new Uint8Array([...f.seed, ...new Uint8Array(32).fill(9)]);
  try {
    await assert.rejects(
      initWallet(x, { import: true, input: base58.encode(bad) }),
      (e) => e instanceof Error && /public key/i.test(e.message),
    );
    assert.equal(existsSync(join(x, "keys", "svm.key")), false);
    assert.deepEqual(existsSync(join(x, "keys")) ? readdirSync(join(x, "keys")) : [], []);
  } finally {
    await cleanup();
  }
});

test("JSON arrays of 64 and 32 integers import; 63 is rejected with the length", async () => {
  const { home, cleanup } = await makeHome();
  const f = await svmFixture();
  try {
    const a64 = await initWallet(join(home, "a64"), { import: true, input: JSON.stringify([...f.secret]) });
    assert.equal(a64.svm, f.address);
    const a32 = await initWallet(join(home, "a32"), { import: true, input: JSON.stringify([...f.seed]) });
    assert.equal(a32.svm, f.address);
    assert.deepEqual([...base58.decode(keyText(join(home, "a32"), "svm.key"))], [...f.secret]);

    await assert.rejects(
      initWallet(join(home, "a63"), { import: true, input: JSON.stringify(new Array(63).fill(1)) }),
      /32 or 64/,
    );
    await assert.rejects(
      initWallet(join(home, "s63"), { import: true, input: base58.encode(new Uint8Array(63).fill(1)) }),
      /32 or 64/,
    );
    for (const d of ["a63", "s63"]) assert.equal(existsSync(join(home, d, "keys")), false);
  } finally {
    await cleanup();
  }
});

test("an existing world-readable home is tightened to 0700, not left open", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX modes");
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  try {
    mkdirSync(x, { mode: 0o755 });
    chmodSync(x, 0o755);
    await initWallet(x, { networks: ["base-sepolia"] });
    assert.equal(mode(x), 0o700);
  } finally {
    await cleanup();
  }
});

test("an unwritable home fails once, names the path, and leaves no partial key", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX modes");
  const { home, cleanup } = await makeHome();
  const x = join(home, "locked");
  try {
    mkdirSync(x, { mode: 0o700 });
    chmodSync(x, 0o500);
    const keys = join(x, "keys");
    await assert.rejects(initWallet(x, { networks: ["base-sepolia"] }), (e) => e instanceof Error && e.message.includes(keys));
    assert.equal(existsSync(keys), false);
  } finally {
    chmodSync(x, 0o700);
    await cleanup();
  }
});