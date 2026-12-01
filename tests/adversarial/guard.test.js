// @ts-check
// Task 8: the spend guard and the approval prompt, attacked from the angles a
// seller controls — price, payTo, extra, timeout — and from the angles the
// environment controls — count, budget, no TTY, two pays at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { makeHome } from "../helpers/tmp-home.js";
import { CAIP2, PAY_TO, USDC, accept, offer, paid, startMockSeller } from "../helpers/mock-seller.js";
import { POLICY_FILE, PolicyError, policyToJson } from "../../src/shared/policy.js";
import { parseUsdc } from "../../src/shared/amount.js";
import { readRows } from "../../src/shared/ledger.js";
import { initWallet } from "../../src/buy/wallet.js";
import { ApprovalDenied, guard, ttyConfirm } from "../../src/buy/guard.js";
import { pay } from "../../src/buy/pay.js";

const EVM_KEY = `0x${"11".repeat(32)}`;
const HOST = "seller.test";
const PAGE = new URL(`https://${HOST}/paid`);
const NOW = new Date("2026-11-30T10:00:00Z");
const OTHER_PAY_TO = "0x0000000000000000000000000000000000000001";
/** @param {string} x @returns {string} */
const testnet = (x) => join(x, "testnet");

/** @param {unknown} e @returns {string} */
const message = (e) => (e instanceof Error ? e.message : String(e));

/** @param {Partial<import("../../src/shared/types.js").Policy>} [over] */
function policy(over = {}) {
  return {
    maxPerRequest: parseUsdc("0.05"),
    dailyBudget: parseUsdc("1.00"),
    dailyCount: 20,
    confirmAbove: parseUsdc("0.02"),
    allow: [{ host: HOST, payTo: PAY_TO }],
    ...over,
  };
}

let seq = 0;
/** @param {Partial<import("../../src/shared/types.js").LedgerRow>} [over] */
function row(over = {}) {
  seq += 1;
  return {
    ts: NOW.toISOString(),
    host: HOST,
    url: PAGE.href,
    path: "/paid",
    method: "GET",
    bodyHash: "sha256:test",
    amount: "0.010000",
    asset: "USDC",
    network: CAIP2,
    payTo: PAY_TO,
    status: "settled",
    requestId: `sha256:${String(seq).padStart(64, "0")}`,
    ...over,
  };
}

/** The fields guard reads, in the SDK's names. @param {Record<string, unknown>} [over] */
function req(over = {}) {
  return {
    scheme: "exact",
    network: CAIP2,
    asset: USDC,
    amount: "10000",
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: { name: "USDC", version: "2" },
    ...over,
  };
}

/** @param {Record<string, unknown>} [over] */
/** @returns {any} */
function context(over = {}) {
  return {
    policy: policy(),
    rows: [],
    now: NOW,
    url: PAGE,
    profile: "testnet",
    confirm: async () => true,
    surface: "hook",
    ...over,
  };
}

/**
 * @param {string} reason
 * @param {any} [r]
 * @param {any} [c]
 */
async function deny(reason, r = req(), c = context()) {
  await assert.rejects(guard(r, c), (e) => {
    assert.ok(e instanceof PolicyError, `expected a PolicyError, got ${message(e)}`);
    assert.equal(/** @type {any} */ (e).reason, reason, `expected reason ${reason}, got ${message(e)}`);
    return true;
  });
}

test("an allowlisted host with the pinned payTo passes", async () => {
  assert.equal(await guard(req(), context()), undefined);
});

test("a host outside the allowlist is denied", async () => {
  await deny("host", req(), context({ url: new URL("https://evil.test/paid") }));
});

test("a payTo that does not match the pin is denied", async () => {
  await deny("payTo", req({ payTo: OTHER_PAY_TO }));
});

test("a price above maxPerRequest is denied", async () => {
  await deny("price", req({ amount: "60000" }));
});

test("an authorization longer than 300 seconds is denied", async () => {
  await deny("timeout", req({ maxTimeoutSeconds: 301 }));
});

test("an authorization of exactly 300 seconds is allowed", async () => {
  assert.equal(await guard(req({ maxTimeoutSeconds: 300 }), context()), undefined);
});

test("an extra key outside the safe set is denied", async () => {
  await deny("extra", req({ extra: { name: "USDC", version: "2", splits: [{ payTo: OTHER_PAY_TO, amount: "5000" }] } }));
});

test("paymentFlow is an allowed extra", async () => {
  assert.equal(await guard(req({ extra: { name: "USDC", version: "2", paymentFlow: "upfront" } }), context()), undefined);
});

test("a scheme other than exact is denied", async () => {
  await deny("scheme", req({ scheme: "upto" }));
});

test("an asset that is not the chain's USDC is denied", async () => {
  await deny("asset", req({ asset: OTHER_PAY_TO }));
});

test("a network outside the selected profile is denied before the asset check", async () => {
  await deny("network", req({ network: "eip155:8453" }), context({ profile: "testnet" }));
  await deny("network", req(), context({ profile: "mainnet" }));
});

test("a network this client does not know is denied", async () => {
  await deny("network", req({ network: "eip155:1" }));
});

test("yesterday's unknown reservation still counts toward the count", async () => {
  await deny(
    "count",
    req(),
    context({ policy: policy({ dailyCount: 1 }), rows: [row({ status: "unknown", ts: "2026-11-29T23:59:00Z" })] }),
  );
});

test("yesterday's unknown reservation still holds budget", async () => {
  await deny(
    "budget",
    req({ amount: "20000" }),
    context({
      policy: policy({ dailyBudget: parseUsdc("0.05") }),
      rows: [row({ status: "unknown", amount: "0.040000", ts: "2026-11-29T23:59:00Z" })],
    }),
  );
});

test("today's settled spend holds budget", async () => {
  await deny(
    "budget",
    req({ amount: "20000" }),
    context({ policy: policy({ dailyBudget: parseUsdc("0.05") }), rows: [row({ amount: "0.040000" })] }),
  );
});

test("preflight never asks the human", async () => {
  let asked = 0;
  await guard(
    req({ amount: "30000" }),
    context({
      surface: "preflight",
      confirm: async () => {
        asked += 1;
        return true;
      },
    }),
  );
  assert.equal(asked, 0);
});

test("the hook asks once, with the amount it is about to sign", async () => {
  /** @type {bigint[]} */
  const asks = [];
  await guard(
    req({ amount: "30000" }),
    context({
      confirm: async (/** @type {bigint} */ amount) => {
        asks.push(amount);
        return true;
      },
    }),
  );
  assert.deepEqual(asks, [30000n]);
});

test("declining the prompt is an ApprovalDenied, not a policy denial", async () => {
  await assert.rejects(guard(req({ amount: "30000" }), context({ confirm: async () => false })), (e) => {
    assert.ok(e instanceof ApprovalDenied);
    assert.equal(e instanceof PolicyError, false);
    return true;
  });
});

test("a non-tty stdin is refused without reading it", async () => {
  const input = new PassThrough();
  let read = 0;
  input.on("data", () => (read += 1));
  const ok = await ttyConfirm(parseUsdc("0.010000"), HOST, PAY_TO, CAIP2, "/paid", /** @type {any} */ (input));
  assert.equal(ok, false);
  assert.equal(read, 0);
});

test("typing the amount approves", async () => {
  const input = new PassThrough();
  /** @type {any} */ (input).isTTY = true;
  input.end("0.010000\n");
  assert.equal(await ttyConfirm(parseUsdc("0.010000"), HOST, PAY_TO, CAIP2, "/paid", /** @type {any} */ (input)), true);
});

test("typing y does not approve", async () => {
  const input = new PassThrough();
  /** @type {any} */ (input).isTTY = true;
  input.end("y\n");
  assert.equal(await ttyConfirm(parseUsdc("0.010000"), HOST, PAY_TO, CAIP2, "/paid", /** @type {any} */ (input)), false);
});

/**
 * A home whose policy allows exactly this seller, with a payTo pin.
 * @param {{ url: string }} seller
 * @param {{ maxPerRequest?: string, dailyBudget?: string, dailyCount?: number, confirmAbove?: string }} [over]
 */
async function setup(seller, over = {}) {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  await initWallet(x, { import: true, input: EVM_KEY, networks: ["base-sepolia"] });
  chmodSync(join(testnet(x), POLICY_FILE), 0o600);
  writeFileSync(
    join(testnet(x), POLICY_FILE),
    policyToJson({
      maxPerRequest: parseUsdc(over.maxPerRequest ?? "0.05"),
      dailyBudget: parseUsdc(over.dailyBudget ?? "1.00"),
      dailyCount: over.dailyCount ?? 20,
      confirmAbove: parseUsdc(over.confirmAbove ?? "0.02"),
      allow: [{ host: new URL(seller.url).host, payTo: PAY_TO }],
    }),
  );
  return { x, cleanup };
}

/** @param {any[]} requests */
const signatures = (requests) =>
  requests.filter((r) => r.headers["payment-signature"] !== undefined).map((r) => r.headers["payment-signature"]);

/** @param {Record<string, unknown>} [over] */
const ask = (over = {}) => ({ status: 402, required: offer([accept(over)]) });

test("a price jump into the approval band asks, and a decline signs nothing", async (t) => {
  const seller = await startMockSeller({ responses: [ask({ amount: "10000" }), ask({ amount: "40000" })] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  let asked = 0;
  await assert.rejects(
    pay({ profile: "testnet",
      url: `${seller.url}/paid`,
      home: x,
      now: () => NOW,
      confirm: async () => {
        asked += 1;
        return false;
      },
    }),
    ApprovalDenied,
  );
  assert.equal(asked, 1);
  assert.equal(seller.requests.length, 2);
  assert.equal(signatures(seller.requests).length, 0);
  const [denied] = readRows(testnet(x));
  assert.equal(denied.status, "aborted");
  assert.equal(denied.amount, "0.000000");
  assert.equal(denied.validBefore, undefined);
});

test("a network swap before signing is denied, not a local failure", async (t) => {
  const seller = await startMockSeller({
    responses: [
      ask(),
      {
        status: 402,
        required: offer([
          accept({ network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" }),
        ]),
      },
    ],
  });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: () => NOW }), (e) => {
    assert.ok(e instanceof PolicyError);
    return true;
  });
  assert.equal(seller.requests.length, 2);
  assert.equal(signatures(seller.requests).length, 0);
  assert.equal(readRows(testnet(x))[0].status, "denied");
});

test("a payTo swap at the same price is denied, never signed", async (t) => {
  const seller = await startMockSeller({ responses: [ask(), { status: 402, required: offer([accept({ payTo: OTHER_PAY_TO })]) }] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: () => NOW }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.equal(/** @type {any} */ (e).reason, "payTo");
    return true;
  });
  assert.equal(seller.requests.length, 2);
  assert.equal(signatures(seller.requests).length, 0);
  const rows = readRows(testnet(x));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "denied");
  assert.equal(rows[0].validBefore, undefined);
});

test("a price jump above the cap on the signed requirements is denied", async (t) => {
  const seller = await startMockSeller({ responses: [ask({ amount: "10000" }), ask({ amount: "60000" })] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: () => NOW }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.equal(/** @type {any} */ (e).reason, "price");
    return true;
  });
  assert.equal(seller.requests.length, 2);
  assert.equal(signatures(seller.requests).length, 0);
  assert.equal(readRows(testnet(x))[0].status, "denied");
});

test("a non-integer price on the signed requirements is denied", async (t) => {
  const seller = await startMockSeller({ responses: [ask({ amount: "10000" }), ask({ amount: "1.5" })] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: () => NOW }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /integer/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
  assert.equal(readRows(testnet(x))[0].status, "denied");
});

test("no tty means aborted, not denied", async (t) => {
  const seller = await startMockSeller({ responses: [ask({ amount: "30000" }), ask({ amount: "30000" })] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: () => NOW }), ApprovalDenied);
  assert.equal(signatures(seller.requests).length, 0);
  assert.equal(readRows(testnet(x))[0].status, "aborted");
});

test("two concurrent pays with budget for one settle exactly once", async (t) => {
  const seller = await startMockSeller({ responses: [ask(), ask(), paid(), ask()] });
  const { x, cleanup } = await setup(seller, { dailyBudget: "0.015" });
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const results = await Promise.allSettled([
    pay({ profile: "testnet", url: `${seller.url}/a`, home: x, now: () => NOW }),
    pay({ profile: "testnet", url: `${seller.url}/b`, home: x, now: () => NOW }),
  ]);

  const ok = results.filter((r) => r.status === "fulfilled");
  assert.equal(ok.length, 1);
  const [rejected] = results.filter((r) => r.status === "rejected");
  assert.equal(/** @type {any} */ (rejected.reason).reason, "budget");
  const rows = readRows(testnet(x));
  assert.equal(rows.filter((r) => r.status === "settled").length, 1);
  assert.equal(rows.filter((r) => r.status === "denied").length, 1);
  assert.equal(signatures(seller.requests).length, 1);
});

test("two concurrent pays of the same request sign once", async (t) => {
  const seller = await startMockSeller();
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const results = await Promise.allSettled([
    pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: () => NOW }),
    pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: () => NOW }),
  ]);

  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled"]);
  assert.equal(seller.requests.length, 3);
  assert.equal(signatures(seller.requests).length, 1);
  const rows = readRows(testnet(x));
  assert.equal(rows.filter((r) => r.status === "settled").length, 1);
  const paidTwice = results.map((r) => (/** @type {any} */ (r).value.replay));
  assert.deepEqual(paidTwice.sort(), [false, true]);
});