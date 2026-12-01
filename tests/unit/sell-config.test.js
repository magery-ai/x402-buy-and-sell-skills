// @ts-check
// Task 10: the seller config schema. The rule under test is that a config is
// read exactly, not charitably: a typo must fail, never default, because the
// five keys decide what is charged and where the money goes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSellConfig } from "../../src/sell/config.js";
import { deriveAta } from "../../src/sell/solana.js";
import { validateSellConfig } from "../../src/sell/validate.js";

const PAY_TO = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const SOL_PAY_TO = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
const SOL_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const SOL_MAINNET_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** @param {Record<string, unknown>} [over] @returns {Record<string, unknown>} */
function base(over = {}) {
  return {
    price: "0.001",
    payTo: PAY_TO,
    network: "base-sepolia",
    target: { type: "url", url: "http://127.0.0.1:8000" },
    ...over,
  };
}

/** @param {Record<string, unknown>} value */
function write(value) {
  const dir = mkdtempSync(join(tmpdir(), "x402-sell-config-"));
  const path = join(dir, "x402.sell.json");
  writeFileSync(path, JSON.stringify(value));
  return { dir, path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** @param {Record<string, unknown>} value @param {RegExp} [message] */
function rejects(value, message) {
  const f = write(value);
  try {
    assert.throws(() => loadSellConfig(f.path), message ?? /^/);
  } finally {
    f.cleanup();
  }
}

test("a five-key config loads, with description omitted", () => {
  const f = write(base());
  try {
    const c = loadSellConfig(f.path);
    assert.equal(c.price, "0.001");
    assert.equal(c.payTo, PAY_TO);
    assert.equal(c.network, "base-sepolia");
    assert.equal(c.description, undefined);
    assert.deepEqual(c.target, { type: "url", url: "http://127.0.0.1:8000" });
  } finally {
    f.cleanup();
  }
});

test("a description and a cmd target load", () => {
  const f = write(base({ description: "prices", target: { type: "cmd", argv: ["python3", "app.py"] } }));
  try {
    const c = loadSellConfig(f.path);
    assert.equal(c.description, "prices");
    assert.deepEqual(c.target, { type: "cmd", argv: ["python3", "app.py"] });
  } finally {
    f.cleanup();
  }
});

test("a sixth key is refused by name", () => {
  rejects(base({ weather: "sunny" }), /unknown key weather/);
});

test("a typo in price is not a default price", () => {
  rejects({ prie: "0.001", payTo: PAY_TO, network: "base-sepolia", target: base().target }, /unknown key prie/);
});

test("cmd argv must be an array of non-empty strings", () => {
  rejects(base({ target: { type: "cmd", argv: "python3 app.py" } }), /argv must be an array/);
  rejects(base({ target: { type: "cmd", argv: [] } }), /argv/);
  rejects(base({ target: { type: "cmd", argv: ["python3", ""] } }), /argv/);
});

test("price must be a positive amount with at most six decimals", () => {
  rejects(base({ price: "0.0000001" }), /price/);
  rejects(base({ price: "0" }), /price/);
  rejects(base({ price: "1e3" }), /price/);
});

test("payTo must pass the EIP-55 checksum", () => {
  rejects(base({ payTo: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" }), /checksum|EIP-55/);
});

test("an unknown network names all four names", () => {
  rejects(base({ network: "ethereum" }), /base, solana, base-sepolia, solana-devnet/);
});

test("mainnet network names load, and the EVM one never probes a chain", async () => {
  const evm = write(base({ network: "base" }));
  const svm = write(base({ payTo: SOL_PAY_TO, network: "solana" }));
  try {
    assert.equal(loadSellConfig(evm.path).network, "base");
    assert.equal(loadSellConfig(svm.path).network, "solana");
    let probed = false;
    await validateSellConfig(loadSellConfig(evm.path), async () => {
      probed = true;
      return true;
    });
    assert.equal(probed, false, "an EVM network has no ATA to check");
  } finally {
    evm.cleanup();
    svm.cleanup();
  }
});

test("Solana mainnet probes the mainnet USDC mint", async () => {
  const f = write(base({ payTo: SOL_PAY_TO, network: "solana" }));
  try {
    /** @type {string | null} */
    let seen = null;
    await validateSellConfig(loadSellConfig(f.path), async (_owner, mint) => {
      seen = mint;
      return true;
    });
    assert.equal(seen, SOL_MAINNET_MINT);
  } finally {
    f.cleanup();
  }
});

test("description is plain text, capped at 200 characters", () => {
  rejects(base({ description: "x".repeat(201) }), /description/);
  rejects(base({ description: "two\nlines" }), /description/);
});

test("a public target needs recorded consent, and only a URL has that field", () => {
  rejects(base({ target: { type: "url", url: "https://api.example.com/v1" } }), /allow-public-target/);
  rejects(base({ target: { type: "cmd", argv: ["python3"], allowPublic: true } }), /allowPublic/);

  const f = write(base({ target: { type: "url", url: "https://api.example.com/v1", allowPublic: true } }));
  try {
    assert.equal(/** @type {any} */ (loadSellConfig(f.path).target).allowPublic, true);
  } finally {
    f.cleanup();
  }
});

test("a Solana payTo must be base58 and its derived USDC ATA must exist", async () => {
  for (const [network, mint] of [
    ["solana-devnet", SOL_USDC_MINT],
    ["solana", SOL_MAINNET_MINT],
  ]) {
    const bad = write(base({ payTo: "not-base58!", network }));
    const sol = write(base({ payTo: SOL_PAY_TO, network }));
    try {
      await assert.rejects(validateSellConfig(loadSellConfig(bad.path), async () => true), /base58/);

      const c = loadSellConfig(sol.path);
      const ata = await deriveAta(SOL_PAY_TO, mint);
      await assert.rejects(
        validateSellConfig(c, async () => false),
        (e) => {
          assert.match(String(e), new RegExp(ata));
          assert.match(String(e), /0\.002 SOL/);
          return true;
        },
      );
      await validateSellConfig(c, async () => true);
    } finally {
      bad.cleanup();
      sol.cleanup();
    }
  }
});

test("a missing config names its path", () => {
  assert.throws(() => loadSellConfig("/tmp/x402-sell-no-such-config.json"), /\/tmp\/x402-sell-no-such-config\.json/);
});