// @ts-check
// PayAI is a mainnet facilitator selected by URL. Its auth is a short-lived
// EdDSA JWT, not CDP's ES256: these tests pin the claims, the key format, the
// per-request freshness and the fact that a testnet seller never loads it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, verify } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CDP_FACILITATOR_URL,
  PAYAI_FACILITATOR_URL,
  TESTNET_FACILITATOR_URL,
  facilitatorFor,
  facilitatorSpec,
} from "../../src/sell/cdp.js";
import { createPayaiAuth, createPayaiClient, payaiJwt } from "../../src/sell/payai.js";
import { SellConfigError } from "../../src/sell/config.js";

const KEY_ID = "kid-fixed";
const NOW_MS = 1_709_700_000_000;
const JTI = "550e8400-e29b-41d4-a716-446655440000";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const DER = /** @type {Buffer} */ (privateKey.export({ format: "der", type: "pkcs8" })).toString("base64");
const SECRET = `payai_sk_${DER}`;

/**
 * @param {string} jwt
 * @param {number} index
 * @returns {any}
 */
function part(jwt, index) {
  return JSON.parse(Buffer.from(jwt.split(".")[index], "base64url").toString("utf8"));
}

/**
 * @param {Record<string, unknown>|string} value
 * @param {number} [mode]
 * @returns {{ path: string, cleanup: () => void }}
 */
function credsFile(value, mode = 0o600) {
  const dir = mkdtempSync(join(tmpdir(), "x402-payai-"));
  const path = join(dir, "facilitator.json");
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value), { mode });
  chmodSync(path, mode);
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const creds = () => credsFile({ apiKeyId: KEY_ID, apiKeySecret: SECRET });

test("the JWT has the documented EdDSA header and claims, signed with the key", () => {
  const jwt = payaiJwt({ apiKeyId: KEY_ID, apiKeySecret: SECRET, now: NOW_MS, jti: JTI });
  assert.equal(jwt.split(".").length, 3);
  assert.deepEqual(part(jwt, 0), { alg: "EdDSA", typ: "JWT", kid: KEY_ID });
  assert.deepEqual(part(jwt, 1), {
    sub: KEY_ID,
    iss: "payai-merchant",
    iat: 1_709_700_000,
    exp: 1_709_700_120,
    jti: JTI,
  });
  const [header, payload, signature] = jwt.split(".");
  assert.equal(signature.includes("="), false, "JWT segments are unpadded base64url");
  assert.equal(
    verify(null, Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, "base64url")),
    true,
  );
});

test("the payai_sk_ prefix and surrounding whitespace are stripped", () => {
  const withPrefix = payaiJwt({ apiKeyId: KEY_ID, apiKeySecret: `  payai_sk_${DER}\n`, now: NOW_MS, jti: JTI });
  const bare = payaiJwt({ apiKeyId: KEY_ID, apiKeySecret: DER, now: NOW_MS, jti: JTI });
  assert.equal(withPrefix, bare);
});

test("a bad key is a config error that never echoes the secret", () => {
  for (const secret of ["payai_sk_not-a-key", Buffer.from("not ed25519").toString("base64")]) {
    assert.throws(
      () => payaiJwt({ apiKeyId: KEY_ID, apiKeySecret: secret, now: NOW_MS, jti: JTI }),
      (e) =>
        e instanceof SellConfigError &&
        /PKCS#8 Ed25519/.test(e.message) &&
        !e.message.includes(secret) &&
        !e.message.includes("not-a-key"),
    );
  }
});

test("the auth hook mints a fresh JWT for every call and never logs the secret", async () => {
  let now = NOW_MS;
  let calls = 0;
  const auth = createPayaiAuth({
    apiKeyId: KEY_ID,
    apiKeySecret: SECRET,
    now: () => {
      calls++;
      return now;
    },
  });
  const first = await auth();
  now += 1000;
  const second = await auth();
  assert.equal(calls, 2, "now() must run per call, not once at construction");
  assert.match(first.verify.Authorization, /^Bearer /);
  assert.equal(first.verify.Authorization, first.settle.Authorization);
  assert.notEqual(first.verify.Authorization, second.verify.Authorization, "each call needs a new token");
  assert.equal(part(first.verify.Authorization.slice(7), 1).iat, 1_709_700_000);
  assert.equal(part(second.verify.Authorization.slice(7), 1).iat, 1_709_700_001);
  assert.notEqual(part(first.verify.Authorization.slice(7), 1).jti, part(second.verify.Authorization.slice(7), 1).jti);
  assert.equal(JSON.stringify(first).includes(SECRET), false);
});

test("the facilitator URL selects the provider, not the credentials file shape", () => {
  const f = creds();
  try {
    const base = { X402_FACILITATOR_CREDENTIALS: f.path };
    const payai = facilitatorSpec({ network: "base", env: { ...base, X402_FACILITATOR_URL: PAYAI_FACILITATOR_URL } });
    assert.deepEqual(payai, { kind: "payai", url: PAYAI_FACILITATOR_URL, apiKeyId: KEY_ID, apiKeySecret: SECRET });
    assert.equal(
      facilitatorSpec({ network: "solana", env: { ...base, X402_FACILITATOR_URL: `${PAYAI_FACILITATOR_URL}/` } }).kind,
      "payai",
    );
    assert.equal(facilitatorSpec({ network: "base", env: { ...base, X402_FACILITATOR_URL: CDP_FACILITATOR_URL } }).kind, "cdp");
    assert.deepEqual(facilitatorSpec({ network: "base-sepolia", env: { X402_FACILITATOR_URL: TESTNET_FACILITATOR_URL } }), {
      kind: "http",
      url: TESTNET_FACILITATOR_URL,
    });
    assert.deepEqual(facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: "https://facilitator.example" } }), {
      kind: "http",
      url: "https://facilitator.example",
    });
    assert.throws(() => facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: TESTNET_FACILITATOR_URL } }), /testnet-only/);
  } finally {
    f.cleanup();
  }
});

test("PayAI refuses a group/other-readable credentials file", { skip: process.platform === "win32" }, () => {
  const f = credsFile({ apiKeyId: KEY_ID, apiKeySecret: SECRET }, 0o644);
  try {
    assert.throws(
      () => facilitatorSpec({ network: "base", env: { X402_FACILITATOR_URL: PAYAI_FACILITATOR_URL, X402_FACILITATOR_CREDENTIALS: f.path } }),
      (e) => e instanceof SellConfigError && /chmod 600/.test(e.message) && !e.message.includes(SECRET),
    );
  } finally {
    f.cleanup();
  }
});

test("facilitatorFor builds a PayAI HTTP client only when that provider is selected", async () => {
  const client = await facilitatorFor({
    kind: "payai",
    url: "http://127.0.0.1:1",
    apiKeyId: KEY_ID,
    apiKeySecret: SECRET,
  });
  assert.equal(client.constructor.name, "HTTPFacilitatorClient");
});

test("the PayAI client sends a fresh Bearer JWT on /verify and /settle", async (t) => {
  /** @type {{ path: string, auth: string | undefined }[]} */
  const calls = [];
  const server = createServer((req, res) => {
    calls.push({ path: req.url ?? "", auth: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/verify") res.end(JSON.stringify({ isValid: true }));
    else if (req.url === "/settle") {
      res.end(JSON.stringify({ success: true, transaction: `0x${"ab".repeat(32)}`, network: "eip155:8453" }));
    } else res.end(JSON.stringify({ kinds: [], extensions: [], signers: {} }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => new Promise((resolve) => server.close(() => resolve(undefined))));
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const client = createPayaiClient({ url: `http://127.0.0.1:${port}`, apiKeyId: KEY_ID, apiKeySecret: SECRET });
  /** @type {any} */
  const payload = { x402Version: 2 };
  /** @type {any} */
  const requirements = {
    scheme: "exact",
    network: "eip155:8453",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    amount: "1000",
    payTo: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
    maxTimeoutSeconds: 60,
  };
  assert.equal((await client.verify(payload, requirements)).isValid, true);
  assert.equal((await client.settle(payload, requirements)).success, true);
  assert.deepEqual(calls.map((c) => c.path), ["/verify", "/settle"]);
  for (const call of calls) {
    assert.match(String(call.auth), /^Bearer /);
    const jwt = String(call.auth).slice(7);
    assert.equal(part(jwt, 0).alg, "EdDSA");
    assert.equal(part(jwt, 0).kid, KEY_ID);
    const [header, body, signature] = jwt.split(".");
    assert.equal(verify(null, Buffer.from(`${header}.${body}`), publicKey, Buffer.from(signature, "base64url")), true);
  }
  assert.notEqual(calls[0].auth, calls[1].auth, "each HTTP call must mint its own token");
});

test("cdp.js lazy-loads PayAI, and payai.js carries no CDP SDK", () => {
  const dir = join(import.meta.dirname, "..", "..", "src", "sell");
  const cdp = readFileSync(join(dir, "cdp.js"), "utf8");
  assert.equal(/\bfrom\s+["']\.\/payai\.js/.test(cdp), false, "payai must not be a static import");
  assert.equal((cdp.match(/import\(["']\.\/payai\.js["']\)/g) ?? []).length, 1);
  assert.equal(readFileSync(join(dir, "payai.js"), "utf8").includes("@coinbase"), false);
});