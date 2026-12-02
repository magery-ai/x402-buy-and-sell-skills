// @ts-check
// Facilitator selection is the seller's money path: it decides which chain's
// settlement service is trusted and whether a CDP secret is read at all. It is
// a pure function of the network and the environment, so every branch is
// tested without a network. The CDP SDK is imported lazily; a testnet seller
// must never load it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CDP_FACILITATOR_URL,
  CREDENTIALS_FILE,
  PAYAI_FACILITATOR_URL,
  TESTNET_FACILITATOR_URL,
  credentialsPath,
  facilitatorFor,
  facilitatorSpec,
  loadCredentials,
} from "../../src/sell/cdp.js";
import { SellConfigError } from "../../src/sell/config.js";

const SECRET = "sentinel-secret-never-echo-this";
let seq = 0;

/**
 * @param {Record<string, unknown>|string} value
 * @param {number} [mode]
 * @returns {{ path: string, cleanup: () => void }}
 */
function credsFile(value, mode = 0o600) {
  const dir = mkdtempSync(join(tmpdir(), "x402-cred-"));
  const path = join(dir, `facilitator-${seq++}.json`);
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value), { mode });
  chmodSync(path, mode);
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const valid = () => credsFile({ apiKeyId: "key-id", apiKeySecret: SECRET });

test("testnet defaults to the x402.org facilitator, zero setup", () => {
  assert.deepEqual(facilitatorSpec({ network: "base-sepolia", env: {} }), {
    kind: "http",
    url: TESTNET_FACILITATOR_URL,
  });
  assert.deepEqual(facilitatorSpec({ network: "solana-devnet", env: {} }), {
    kind: "http",
    url: TESTNET_FACILITATOR_URL,
  });
});

test("a mainnet network defaults to CDP and needs the credentials file", () => {
  const f = valid();
  try {
    assert.deepEqual(facilitatorSpec({ network: "base", env: { X402_FACILITATOR_CREDENTIALS: f.path } }), {
      kind: "cdp",
      url: CDP_FACILITATOR_URL,
      apiKeyId: "key-id",
      apiKeySecret: SECRET,
    });
    assert.deepEqual(facilitatorSpec({ network: "solana", env: { X402_FACILITATOR_CREDENTIALS: f.path } }).kind, "cdp");
  } finally {
    f.cleanup();
  }
  assert.throws(() => facilitatorSpec({ network: "base", env: {} }), /facilitator\.json/);
  assert.throws(() => facilitatorSpec({ network: "solana", env: {} }), /facilitator\.json/);
});

test("a testnet-shaped credentials file is refused on the Solana mainnet path", () => {
  const f = credsFile({ apiKeyId: "key-id", apiKeySecret: SECRET, testnet: true });
  try {
    assert.throws(
      () => facilitatorSpec({ network: "solana", env: { X402_FACILITATOR_CREDENTIALS: f.path } }),
      (e) => e instanceof SellConfigError && /testnet/.test(e.message) && !e.message.includes(SECRET),
    );
  } finally {
    f.cleanup();
  }
});

test("mainnet refuses the x402.org facilitator by name, trailing slash included", () => {
  for (const url of [TESTNET_FACILITATOR_URL, `${TESTNET_FACILITATOR_URL}/`]) {
    assert.throws(() => facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: url } }), /testnet-only/);
    assert.throws(() => facilitatorSpec({ network: "solana", env: { X402_FACILITATOR_URL: url } }), /testnet-only/);
  }
});

test("an explicit non-CDP URL is a plain HTTP facilitator, trailing slash stripped", () => {
  assert.deepEqual(
    facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: "http://127.0.0.1:1/" } }),
    { kind: "http", url: "http://127.0.0.1:1" },
  );
  assert.deepEqual(
    facilitatorSpec({ network: "base-sepolia", env: { X402_FACILITATOR_URL: "https://facilitator.example" } }),
    { kind: "http", url: "https://facilitator.example" },
  );
});

test("testnet on CDP is an explicit opt-in that still needs credentials", () => {
  const f = valid();
  try {
    const spec = facilitatorSpec({
      network: "base-sepolia",
      env: { X402_FACILITATOR_URL: CDP_FACILITATOR_URL, X402_FACILITATOR_CREDENTIALS: f.path },
    });
    assert.equal(spec.kind, "cdp");
    assert.throws(() => facilitatorSpec({ network: "base-sepolia", env: { X402_FACILITATOR_URL: CDP_FACILITATOR_URL } }), /facilitator\.json/);
  } finally {
    f.cleanup();
  }
});

test("PayAI is anonymous when no credentials file exists", async () => {
  // PayAI's free tier is 1,000 credits with no account and no key. An empty
  // home must reach the plain HTTP client, not throw for a missing file.
  const home = mkdtempSync(join(tmpdir(), "x402-no-creds-"));
  try {
    for (const network of /** @type {const} */ (["base", "solana"])) {
      const spec = facilitatorSpec({ network, env: { X402_FACILITATOR_URL: PAYAI_FACILITATOR_URL }, home });
      assert.deepEqual(spec, { kind: "http", url: PAYAI_FACILITATOR_URL });
      const client = await facilitatorFor(spec);
      assert.equal(client.constructor.name, "HTTPFacilitatorClient");
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a PayAI credentials file at the default path selects the signed client", () => {
  const home = mkdtempSync(join(tmpdir(), "x402-creds-home-"));
  try {
    mkdirSync(join(home, ".x402"), { recursive: true });
    const path = join(home, ".x402", CREDENTIALS_FILE);
    writeFileSync(path, JSON.stringify({ apiKeyId: "key-id", apiKeySecret: SECRET }), { mode: 0o600 });
    chmodSync(path, 0o600);
    assert.deepEqual(facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: PAYAI_FACILITATOR_URL }, home }), {
      kind: "payai",
      url: PAYAI_FACILITATOR_URL,
      apiKeyId: "key-id",
      apiKeySecret: SECRET,
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("PayAI with credentials uses the signed JWT client", async () => {
  const f = valid();
  try {
    const spec = facilitatorSpec({
      network: "base",
      env: { X402_FACILITATOR_URL: PAYAI_FACILITATOR_URL, X402_FACILITATOR_CREDENTIALS: f.path },
    });
    assert.equal(spec.kind, "payai");
    const client = await facilitatorFor(spec);
    assert.equal(client.constructor.name, "HTTPFacilitatorClient");
  } finally {
    f.cleanup();
  }
});

test("an invalid PayAI credentials file fails loudly, never downgrades to anonymous", () => {
  const f = credsFile({ apiKeyId: "key-id", apiKeySecret: SECRET, extra: "x" });
  try {
    assert.throws(
      () => facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: PAYAI_FACILITATOR_URL, X402_FACILITATOR_CREDENTIALS: f.path } }),
      (e) => e instanceof SellConfigError && /unknown key/.test(e.message) && !e.message.includes(SECRET),
    );
  } finally {
    f.cleanup();
  }
});

test("an explicit missing credentials path is an error, not the anonymous tier", () => {
  const missing = join(tmpdir(), "x402-no-such-payai-credentials.json");
  assert.throws(
    () => facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: PAYAI_FACILITATOR_URL, X402_FACILITATOR_CREDENTIALS: missing } }),
    (e) => e instanceof SellConfigError && e.message.includes(missing),
  );
});

test("CDP still requires credentials, even with an empty home", () => {
  const home = mkdtempSync(join(tmpdir(), "x402-cdp-no-creds-"));
  try {
    assert.throws(
      () => facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: CDP_FACILITATOR_URL }, home }),
      /facilitator\.json/,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an invalid facilitator URL is a config error", () => {
  assert.throws(() => facilitatorSpec({ network: "base-sepolia", env: { X402_FACILITATOR_URL: "not a url" } }), /URL/);
  assert.throws(() => facilitatorSpec({ network: "base-sepolia", env: { X402_FACILITATOR_URL: "ftp://example.com" } }), /http/);
});

test("our CDP URL is the SDK's, not a copy that can drift", async () => {
  const sdk = await import("@coinbase/cdp-sdk/x402");
  assert.equal(CDP_FACILITATOR_URL, sdk.CDP_FACILITATOR_URL);
});

test("a 0600 credentials file loads", () => {
  const f = valid();
  try {
    assert.deepEqual(loadCredentials(f.path), { apiKeyId: "key-id", apiKeySecret: SECRET });
  } finally {
    f.cleanup();
  }
});

test("a group- or other-readable file is refused with the chmod fix", { skip: process.platform === "win32" }, () => {
  const f = credsFile({ apiKeyId: "key-id", apiKeySecret: SECRET }, 0o644);
  try {
    assert.throws(
      () => loadCredentials(f.path),
      (e) => e instanceof SellConfigError && /chmod 600/.test(e.message) && !e.message.includes(SECRET),
    );
  } finally {
    f.cleanup();
  }
});

test("unknown keys are refused, and no error echoes the secret", () => {
  const f = credsFile({ apiKeyId: "key-id", apiKeySecret: SECRET, extra: "x" });
  try {
    assert.throws(
      () => loadCredentials(f.path),
      (e) => e instanceof SellConfigError && /unknown key/.test(e.message) && !e.message.includes(SECRET),
    );
  } finally {
    f.cleanup();
  }
});

test("a missing credentials file names the path it looked at", () => {
  const path = join(tmpdir(), "x402-no-such-facilitator.json");
  assert.throws(
    () => loadCredentials(path),
    (e) => e instanceof SellConfigError && e.message.includes(path),
  );
});

test("the default path resolves under ~/.x402 without reading or creating it", () => {
  const home = mkdtempSync(join(tmpdir(), "x402-home-"));
  try {
    assert.equal(credentialsPath({}, home), join(home, ".x402", CREDENTIALS_FILE));
    assert.equal(existsSync(join(home, ".x402", CREDENTIALS_FILE)), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("X402_FACILITATOR_CREDENTIALS overrides the home default", () => {
  assert.equal(credentialsPath({ X402_FACILITATOR_CREDENTIALS: "/tmp/custom.json" }, "/ignored"), "/tmp/custom.json");
});

test("loadCredentials() with no argument uses the override, never the real home", () => {
  const f = valid();
  const saved = process.env.X402_FACILITATOR_CREDENTIALS;
  process.env.X402_FACILITATOR_CREDENTIALS = f.path;
  try {
    assert.deepEqual(loadCredentials(), { apiKeyId: "key-id", apiKeySecret: SECRET });
  } finally {
    if (saved === undefined) delete process.env.X402_FACILITATOR_CREDENTIALS;
    else process.env.X402_FACILITATOR_CREDENTIALS = saved;
    f.cleanup();
  }
});

test("facilitatorFor builds an HTTP client for a plain URL", async () => {
  const client = await facilitatorFor({ kind: "http", url: "http://127.0.0.1:1" });
  assert.equal(client.constructor.name, "HTTPFacilitatorClient");
});

test("cdp.js imports the CDP SDK only inside facilitatorFor", () => {
  const text = readFileSync(join(import.meta.dirname, "..", "..", "src", "sell", "cdp.js"), "utf8");
  assert.equal(/\bfrom\s+["']@coinbase\/cdp-sdk/.test(text), false, "the SDK must not be a static import");
  assert.equal((text.match(/import\(["']@coinbase\/cdp-sdk\/x402["']\)/g) ?? []).length, 1);
});