// @ts-check
// A mainnet wrap is the moment a project starts taking real USDC, so it is
// gated on a human typing the price. These tests drive the library boundary:
// no TTY, no confirmation, no directory. The prompt itself is tested against a
// fake terminal so a refactor cannot silently accept "y".
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { WrapApprovalDenied, wrap } from "../../src/sell/wrap.js";
import { confirmWrap } from "../../src/sell/wrap-confirm.js";
import { isTTY, readLine } from "../../src/shared/tty.js";

const PAY_TO = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "x402-consent-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A mainnet wrap needs a facilitator URL only so this test is about consent. @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
async function withFacilitator(fn) {
  const saved = process.env.X402_FACILITATOR_URL;
  process.env.X402_FACILITATOR_URL = "http://127.0.0.1:1";
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.X402_FACILITATOR_URL;
    else process.env.X402_FACILITATOR_URL = saved;
  }
}

/**
 * @param {string} out
 * @returns {{ target: { type: "url", url: string }, price: string, payTo: string, network: string, out: string }}
 */
const base = (out) => ({
  target: { type: "url", url: "http://127.0.0.1:8000" },
  price: "0.001",
  payTo: PAY_TO,
  network: "base",
  out,
});

/** A readable that reports itself as a terminal. @returns {PassThrough} */
function tty() {
  const stream = new PassThrough();
  // @ts-expect-error the test double claims the isTTY marker
  stream.isTTY = true;
  return stream;
}

/** @param {PassThrough} stream @param {string} line */
function answer(stream, line) {
  stream.write(`${line}\n`);
}

/** @template T @param {() => Promise<T>} fn @returns {Promise<{ value?: T, stderr: string }>} */
async function captureStderr(fn) {
  const write = process.stderr.write;
  let out = "";
  process.stderr.write = (chunk) => {
    out += String(chunk);
    return true;
  };
  try {
    return { value: await fn(), stderr: out };
  } finally {
    process.stderr.write = write;
  }
}

test("a mainnet wrap with neither a TTY nor consent is refused before writing", async () => {
  const s = scratch();
  try {
    await withFacilitator(async () => {
      const out = join(s.dir, "paid-api");
      await assert.rejects(wrap(base(out)), WrapApprovalDenied);
      assert.equal(existsSync(out), false);
    });
  } finally {
    s.cleanup();
  }
});

test("a declined prompt is refused and writes nothing", async () => {
  const s = scratch();
  try {
    await withFacilitator(async () => {
      const out = join(s.dir, "paid-api");
      await assert.rejects(
        wrap({ ...base(out), confirm: async () => false }),
        (e) => e instanceof WrapApprovalDenied && /not approved|declined/i.test(e.message),
      );
      assert.equal(existsSync(out), false);
      assert.deepEqual(readdirSync(s.dir), []);
    });
  } finally {
    s.cleanup();
  }
});

test("an accepted prompt writes the project, and confirm sees price and network", async () => {
  const s = scratch();
  try {
    await withFacilitator(async () => {
      const out = join(s.dir, "paid-api");
      /** @type {[string, string] | null} */
      let seen = null;
      await wrap({
        ...base(out),
        confirm: async (price, network) => {
          seen = [price, network];
          return price === "0.001";
        },
      });
      assert.deepEqual(seen, ["0.001", "base"]);
      assert.equal(existsSync(join(out, "x402.sell.json")), true);
    });
  } finally {
    s.cleanup();
  }
});

test("--accept-real-money skips the prompt entirely", async () => {
  const s = scratch();
  try {
    await withFacilitator(async () => {
      const out = join(s.dir, "paid-api");
      await wrap({
        ...base(out),
        acceptRealMoney: true,
        confirm: async () => {
          throw new Error("the prompt must not run");
        },
      });
      assert.equal(existsSync(join(out, "x402.sell.json")), true);
    });
  } finally {
    s.cleanup();
  }
});

test("a testnet wrap needs no consent, even with no TTY", async () => {
  const s = scratch();
  try {
    const out = join(s.dir, "paid-api");
    await wrap({ ...base(out), network: "base-sepolia" });
    assert.equal(existsSync(join(out, "x402.sell.json")), true);
  } finally {
    s.cleanup();
  }
});

test("confirmWrap refuses without a TTY", async () => {
  const input = new PassThrough();
  /** @type {any} */
  const asStream = input;
  const denied = await confirmWrap("0.001", "base", { payTo: PAY_TO, target: base("x").target }, asStream);
  assert.equal(denied, false);
});

test("confirmWrap prints the network, price, payTo and target, then needs the price typed", async () => {
  const input = tty();
  const details = { payTo: PAY_TO, target: base("x").target };
  const { value, stderr } = await captureStderr(async () => {
    const p = confirmWrap("0.001", "base", details, /** @type {any} */ (input));
    answer(input, "0.001");
    return p;
  });
  assert.equal(value, true);
  assert.match(stderr, /Base/);
  assert.match(stderr, /0\.001 USDC/);
  assert.ok(stderr.includes(PAY_TO));
  assert.ok(stderr.includes("http://127.0.0.1:8000"));
});

test("confirmWrap refuses a wrong or unparsable answer", async () => {
  for (const typed of ["0.002", "y", ""]) {
    const input = tty();
    const { value } = await captureStderr(async () => {
      const p = confirmWrap("0.001", "base", { payTo: PAY_TO, target: base("x").target }, /** @type {any} */ (input));
      answer(input, typed);
      return p;
    });
    assert.equal(value, false, `typed ${JSON.stringify(typed)} must not approve`);
  }
});

test("the generated mainnet README describes real money and credentials", async () => {
  const s = scratch();
  try {
    await withFacilitator(async () => {
      const out = join(s.dir, "mainnet");
      await wrap({ ...base(out), acceptRealMoney: true });
      const text = readFileSync(join(out, "README.md"), "utf8");
      assert.match(text, /real USDC/);
      assert.match(text, /facilitator\.json/);
      assert.match(text, /no gas/);
      assert.match(text, /X402_RPC_URL/);
    });
    const testnet = join(s.dir, "testnet");
    await wrap({ ...base(testnet), network: "base-sepolia" });
    assert.doesNotMatch(readFileSync(join(testnet, "README.md"), "utf8"), /Real money/);
  } finally {
    s.cleanup();
  }
});

test("readLine resolves the first line and isTTY reflects the stream", async () => {
  const input = tty();
  const line = readLine(/** @type {any} */ (input));
  answer(input, "first");
  answer(input, "second");
  assert.equal(await line, "first");
  assert.equal(isTTY(/** @type {any} */ (input)), true);
  assert.equal(isTTY(/** @type {any} */ ({ isTTY: false })), false);
  assert.equal(isTTY(/** @type {any} */ ({})), false);
});