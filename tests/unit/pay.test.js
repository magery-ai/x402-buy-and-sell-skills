// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHome } from "../helpers/tmp-home.js";
import { CAIP2, PAY_TO, USDC, accept, b64, offer, paid, startMockSeller } from "../helpers/mock-seller.js";
import { POLICY_FILE, PolicyError, policyToJson } from "../../src/shared/policy.js";
import { parseUsdc } from "../../src/shared/amount.js";
import { readRows } from "../../src/shared/ledger.js";
import { cachePath } from "../../src/shared/request-id.js";
import { initWallet } from "../../src/buy/wallet.js";
import { NETWORKS, OutcomeUnknown, RemoteFailed, pay } from "../../src/buy/pay.js";

const EVM_KEY = `0x${"11".repeat(32)}`;
/** The mock seller speaks Base Sepolia, so these library tests drive testnet. */
/** @param {string} x @returns {string} */
const testnet = (x) => join(x, "testnet");

/** @param {unknown} e @returns {string} */
const message = (e) => (e instanceof Error ? e.message : String(e));
const FAST = { probeMs: 50, paidMs: 50 };

/** The probe, the SDK's own look at the offer, and the paid request. */
const ASK = [
  { status: 402, required: offer([accept()]) },
  { status: 402, required: offer([accept()]) },
  paid(),
];
/** Two payments' worth of scripted answers, for tests that pay twice. */
const twice = () => [...ASK, ...ASK];

/** A movable clock, so the 120 s retry guard and the 7-day idempotency window are testable. */
function clock(start = "2026-11-30T10:00:00Z") {
  let t = new Date(start);
  return {
    now: () => t,
    /** @param {string} iso */
    set: (iso) => (t = new Date(iso)),
  };
}

/**
 * @param {{ networks?: ("base-sepolia"|"solana-devnet")[], maxPerRequest?: string }} [opts]
 */
async function setup(opts = {}) {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  const networks = opts.networks ?? ["base-sepolia"];
  await (networks.includes("base-sepolia")
    ? initWallet(x, { import: true, input: EVM_KEY, networks })
    : initWallet(x, { networks }));
  chmodSync(join(testnet(x), POLICY_FILE), 0o600);
  /** @type {import("../../src/shared/types.js").Policy} */
  const p = {
    maxPerRequest: parseUsdc(opts.maxPerRequest ?? "1.00"),
    dailyBudget: parseUsdc("10.00"),
    dailyCount: 100,
    confirmAbove: parseUsdc("0.50"),
    allow: [],
  };
  const write = () => writeFileSync(join(testnet(x), POLICY_FILE), policyToJson(p));
  write();
  return {
    x,
    cleanup,
    /** The guard refuses any host that is not allowlisted. @param {{ url: string }[]} sellers */
    open: (...sellers) => {
      p.allow = sellers.map((s) => ({ host: new URL(s.url).host, payTo: PAY_TO }));
      write();
    },
  };
}

/**
 * @param {{ headers: Record<string, unknown> }[]} requests
 * @returns {any[]}
 */
const signatures = (requests) =>
  requests
    .filter((r) => r.headers["payment-signature"] !== undefined)
    .map((r) => JSON.parse(Buffer.from(/** @type {string} */ (r.headers["payment-signature"]), "base64").toString()));

test("a 200 on the probe is returned uncharged and writes nothing", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({ responses: [{ status: 200, body: '{"free":true}' }] });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  const result = await pay({ profile: "testnet", url: `${seller.url}/free`, home: x, now: clock().now });

  assert.deepEqual(result, { status: 200, body: '{"free":true}', paid: false, replay: false });
  assert.equal(seller.requests.length, 1);
  assert.equal(existsSync(join(testnet(x), "ledger.jsonl")), false);
});

test("an acceptable offer is paid once and recorded with its tx and validBefore", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller();
  const c = clock();
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);
  // The SDK stamps validBefore from the real clock, not the injected one, so
  // compare against a window: the signing can cross a one-second boundary.
  const before = Math.floor(Date.now() / 1000);

  const result = await pay({ profile: "testnet", url: `${seller.url}/paid?symbol=ETH`, home: x, now: c.now });

  assert.equal(result.paid, true);
  assert.equal(result.replay, false);
  assert.equal(result.status, 200);
  assert.equal(result.body, '{"ok":true}');
  assert.equal(result.tx, "0xsettled");

  const rows = readRows(testnet(x));
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.status, "settled");
  assert.equal(row.tx, "0xsettled");
  assert.equal(row.host, `127.0.0.1:${new URL(seller.url).port}`);
  assert.equal(row.path, "/paid?symbol=ETH");
  assert.equal(row.method, "GET");
  assert.equal(row.amount, "0.010000");
  assert.equal(row.asset, "USDC");
  assert.equal(row.network, CAIP2);
  assert.equal(row.payTo, PAY_TO);
  assert.equal(row.validBefore, "2026-11-30T10:01:00.000Z");
  assert.match(row.requestId, /^sha256:[0-9a-f]{64}$/);

  // The signature the mock actually received is the one the row describes.
  const [payload] = signatures(seller.requests);
  assert.equal(payload.accepted.amount, "10000");
  assert.equal(payload.accepted.payTo, PAY_TO);
  assert.equal(payload.payload.authorization.value, "10000");
  const signedValidBefore = Number(payload.payload.authorization.validBefore);
  assert.ok(
    signedValidBefore >= before + 60 && signedValidBefore <= before + 62,
    `validBefore ${signedValidBefore} outside ${before + 60}..${before + 62}`,
  );
});

test("an empty accepts list is denied, not guessed", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({ responses: [{ status: 402, required: offer([]) }] });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: seller.url, home: x, now: clock().now }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /no acceptable payment option/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
  const rows = readRows(testnet(x));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "denied");
  assert.equal(rows[0].validBefore, undefined);
});

test("selection takes the allowed network's USDC entry, not the cheapest one", async (t) => {
  const { x, cleanup, open } = await setup();
  const mixed = offer([
    accept({ network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }),
    accept({ amount: "20000" }),
    accept({ network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", amount: "1000" }),
  ]);
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: mixed },
      { status: 402, required: mixed },
      paid(),
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  const result = await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now });

  assert.equal(result.paid, true);
  const [payload] = signatures(seller.requests);
  assert.equal(payload.accepted.network, CAIP2);
  assert.equal(payload.accepted.asset, USDC);
  assert.equal(payload.accepted.amount, "20000");
  assert.equal(readRows(testnet(x))[0].amount, "0.020000");
});

test("settled with a 500 is exit 6: money moved, the resource failed", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: offer([accept()]) },
      { status: 402, required: offer([accept()]) },
      { status: 500, settle: { success: true, transaction: "0xsettled500", network: CAIP2 }, body: '{"error":"boom"}' },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now }), (e) => {
    assert.ok(e instanceof RemoteFailed);
    assert.equal(e.status, 500);
    assert.equal(e.body, '{"error":"boom"}');
    return true;
  });
  const rows = readRows(testnet(x));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "settled");
  assert.equal(rows[0].tx, "0xsettled500");
});

test("settled with a 302 is exit 6 and the redirect is never followed", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: offer([accept()]) },
      { status: 402, required: offer([accept()]) },
      { status: 302, headers: { location: "/next" }, settle: { success: true, transaction: "0xsettled302", network: CAIP2 }, body: "moved" },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now }), (e) => {
    assert.ok(e instanceof RemoteFailed);
    assert.equal(e.status, 302);
    return true;
  });
  assert.equal(seller.requests.length, 3);
  assert.equal(seller.requests.some((r) => r.url === "/next"), false);
  assert.equal(readRows(testnet(x))[0].status, "settled");
});

test("settle_failed is unknown, never a free retry", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: offer([accept()]) },
      { status: 402, required: offer([accept()]) },
      { status: 200, settle: { success: false, errorReason: "insufficient_funds", transaction: "", network: CAIP2 }, body: '{"ok":false}' },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now }), OutcomeUnknown);
  const rows = readRows(testnet(x));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "unknown");
  assert.notEqual(rows[0].validBefore, undefined);
  assert.equal(rows[0].tx, undefined);
});

test("a transport drop after signing is unknown, not a failure", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: offer([accept()]) },
      { status: 402, required: offer([accept()]) },
      { drop: true },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now }), OutcomeUnknown);
  assert.equal(signatures(seller.requests).length, 1);
  assert.equal(readRows(testnet(x))[0].status, "unknown");
});

test("a 2xx with no settlement header is unknown: a 200 alone proves nothing", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: offer([accept()]) },
      { status: 402, required: offer([accept()]) },
      { status: 200, body: '{"ok":true}' },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now }), OutcomeUnknown);
  assert.equal(readRows(testnet(x))[0].status, "unknown");
});

test("a 302 with no settlement header is unknown, and still not followed", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: offer([accept()]) },
      { status: 402, required: offer([accept()]) },
      { status: 302, headers: { location: "/next" }, body: "moved" },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now }), OutcomeUnknown);
  assert.equal(seller.requests.length, 3);
  assert.equal(readRows(testnet(x))[0].status, "unknown");
});

test("x402 version 1 in the header is denied by name, nothing signed", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [{ status: 402, required: offer([accept()], 1) }],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: seller.url, home: x, now: clock().now }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /version\s*1/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
  assert.equal(readRows(testnet(x))[0].status, "denied");
});

test("a declaration with no x402Version is denied, nothing signed", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [{ status: 402, required: { accepts: [accept()] } }],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: seller.url, home: x, now: clock().now }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /version/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
});

test("a stalled probe times out as a local failure with nothing signed", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({ responses: [{ status: 402, required: offer([accept()]), delayMs: 500 }] });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: seller.url, home: x, now: clock().now, timeouts: FAST }), (e) => {
    assert.equal(e instanceof OutcomeUnknown, false);
    assert.match(message(e), /probe failed after 50ms; nothing was paid/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
  assert.equal(existsSync(join(testnet(x), "ledger.jsonl")), false);
});

test("a stalled paid request is unknown, because the signature exists", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: offer([accept()]) },
      { status: 402, required: offer([accept()]) },
      { delayMs: 500 },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now, timeouts: FAST }), OutcomeUnknown);
  assert.equal(signatures(seller.requests).length, 1);
  assert.equal(readRows(testnet(x))[0].status, "unknown");
});

test("a 302 on the probe is printed, uncharged, and not followed", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [{ status: 302, headers: { location: "/next" }, body: "moved" }],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  const result = await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now });

  assert.deepEqual(result, { status: 302, body: "moved", paid: false, replay: false });
  assert.equal(seller.requests.length, 1);
});

test("the same idempotency key and request replays the cached body once", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller();
  const c = clock();
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  const first = await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: c.now, idempotencyKey: "k1" });
  // Past the 120 s retry guard, inside the 7-day idempotency window: only the
  // caller's key can explain the replay.
  c.set("2026-11-30T10:05:00Z");
  const again = await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: c.now, idempotencyKey: "k1" });

  assert.equal(first.replay, false);
  assert.equal(again.replay, true);
  assert.equal(again.paid, true);
  assert.equal(again.body, '{"ok":true}');
  assert.equal(again.tx, "0xsettled");
  assert.equal(seller.requests.length, 3);
  assert.equal(readRows(testnet(x)).length, 1);
});

test("the same key with a different body pays again", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({ responses: twice() });
  const c = clock();
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: c.now, method: "POST", body: "a", idempotencyKey: "k2" });
  c.set("2026-11-30T10:05:00Z");
  const again = await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: c.now, method: "POST", body: "b", idempotencyKey: "k2" });

  assert.equal(again.replay, false);
  assert.equal(seller.requests.length, 6);
  assert.equal(readRows(testnet(x)).filter((r) => r.status === "settled").length, 2);
});

test("an unresolved unknown with the same key blocks until resolve", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      { status: 402, required: offer([accept()]) },
      { status: 402, required: offer([accept()]) },
      { drop: true },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now, idempotencyKey: "k3" }), OutcomeUnknown);
  const before = seller.requests.length;
  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now, idempotencyKey: "k3" }), (e) => {
    assert.ok(e instanceof OutcomeUnknown);
    assert.match(message(e), /resolve/);
    return true;
  });
  assert.equal(seller.requests.length, before);
  assert.equal(readRows(testnet(x)).length, 1);
});

test("the same key pays again when the host, path, query, or method differs", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({ responses: Array.from({ length: 6 }, () => ASK).flat() });
  const other = await startMockSeller({ responses: ASK });
  const c = clock();
  t.after(() => Promise.all([seller.close(), other.close(), cleanup()]));
  await open(seller, other);

  /** @param {string} base @param {string} path @param {{ method?: string, body?: string }} [rest] */
  const again = (base, path, rest = {}) =>
    pay({ profile: "testnet", url: `${base}${path}`, home: x, now: c.now, idempotencyKey: "k4", ...rest });

  await again(seller.url, "/a");
  await again(seller.url, "/b");
  await again(seller.url, "/a?x=1");
  await again(seller.url, "/a?x=2");
  await again(seller.url, "/a", { method: "POST", body: "p" });
  await again(seller.url, "/a", { method: "PUT", body: "p" });
  await again(other.url, "/a");

  const settled = readRows(testnet(x)).filter((r) => r.status === "settled");
  assert.equal(settled.length, 7);
  assert.equal(new Set(settled.map((r) => r.requestId)).size, 7);
});

test("two calls that differ only in an explicit header are two payments", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({ responses: twice() });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  const a = await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now, headers: { Authorization: "Bearer a" } });
  const b = await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now, headers: { Authorization: "Bearer b" } });

  assert.equal(a.paid, true);
  assert.equal(b.paid, true);
  const rows = readRows(testnet(x));
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].requestId, rows[1].requestId);
  // The header rides on every request of its payment, probe included.
  const auths = seller.requests.map((r) => String(r.headers["authorization"]));
  assert.deepEqual([...new Set(auths)], ["Bearer a", "Bearer b"]);
});

test("the selected network must have a key, and the error says how to get one", async (t) => {
  const { x, cleanup, open } = await setup({ networks: ["solana-devnet"] });
  const seller = await startMockSeller();
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: clock().now }), (e) => {
    assert.equal(e instanceof OutcomeUnknown, false);
    assert.match(message(e), /no evm key/i);
    assert.match(message(e), /x402-buy init --networks base-sepolia/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
});

test("a solana offer without a solana key is refused before any signing", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [
      {
        status: 402,
        required: offer([
          accept({
            network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
            asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
            // The SVM exact scheme always adds these; this case is about the
            // missing wallet key, not about the offer shape.
            extra: { feePayer: "So11111111111111111111111111111111111111112", transactionVersions: [0] },
          }),
        ]),
      },
    ],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: seller.url, home: x, now: clock().now }), (e) => {
    assert.match(message(e), /no solana key/i);
    assert.match(message(e), /x402-buy init --networks solana-devnet/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
});

test("a successful pay prunes cached bodies older than 7 days", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller();
  const c = clock();
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  mkdirSync(join(testnet(x), "cache"), { recursive: true });
  const stale = cachePath(testnet(x), `sha256:${"a".repeat(64)}`);
  const fresh = cachePath(testnet(x), `sha256:${"b".repeat(64)}`);
  writeFileSync(stale, "{}");
  writeFileSync(fresh, "{}");
  const eightDaysAgo = (c.now().getTime() - 8 * 86_400_000) / 1000;
  utimesSync(stale, eightDaysAgo, eightDaysAgo);

  await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, now: c.now });

  assert.equal(existsSync(stale), false);
  assert.equal(existsSync(fresh), true);
  assert.equal(readFileSync(cachePath(testnet(x), readRows(testnet(x))[0].requestId), "utf8"), '{"ok":true}');
});

test("a network the SDK does not know is not silently paid", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [{ status: 402, required: offer([accept({ network: "eip155:1", asset: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" })]) }],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: seller.url, home: x, now: clock().now }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /no acceptable payment option/);
    assert.match(message(e), /eip155:1/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
});

test("a non-integer amount is denied rather than rounded", async (t) => {
  const { x, cleanup, open } = await setup();
  const seller = await startMockSeller({
    responses: [{ status: 402, required: offer([accept({ amount: "1.5" })]) }],
  });
  t.after(() => Promise.all([seller.close(), cleanup()]));
  await open(seller);

  await assert.rejects(pay({ profile: "testnet", url: seller.url, home: x, now: clock().now }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /integer/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
});

test("pay defaults to the mainnet profile and names the missing mainnet policy", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  try {
    await initWallet(x, { import: true, input: EVM_KEY, networks: ["base-sepolia"] });
    rmSync(join(x, "mainnet", POLICY_FILE));

    await assert.rejects(
      pay({ url: "http://127.0.0.1:1/x", home: x }),
      (e) => /mainnet/.test(message(e)) && /x402-buy init/.test(message(e)),
    );
  } finally {
    await cleanup();
  }
});

test("NETWORKS is the four-network table and carries no facilitator", () => {
  assert.deepEqual(NETWORKS["base-sepolia"], {
    profile: "testnet",
    caip2: "eip155:84532",
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    label: "Base Sepolia",
  });
  assert.deepEqual(NETWORKS["solana-devnet"], {
    profile: "testnet",
    caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    label: "Solana devnet",
  });
  assert.equal(NETWORKS.base.profile, "mainnet");
  assert.equal(NETWORKS.solana.profile, "mainnet");
  assert.equal("facilitator" in NETWORKS["base-sepolia"], false);
  // b64 is exported for tests that build a hand-made PAYMENT-REQUIRED header.
  assert.equal(typeof b64(offer([accept()])), "string");
});