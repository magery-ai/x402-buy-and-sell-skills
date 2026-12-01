// @ts-check
// The profile boundary, attacked from the seller's side: the 402 can narrow
// which network is paid, but it can never move a payment into or out of the
// profile the command chose. Mainnet policies name their network, so a host
// approved for Base cannot be paid on Solana.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHome } from "../helpers/tmp-home.js";
import { accept, offer, paid, startMockSeller } from "../helpers/mock-seller.js";
import { NETWORKS } from "../../src/buy/networks.js";
import { POLICY_FILE, PolicyError, policyToJson } from "../../src/shared/policy.js";
import { parseUsdc } from "../../src/shared/amount.js";
import { dayTotals, readRows } from "../../src/shared/ledger.js";
import { initWallet } from "../../src/buy/wallet.js";
import { pay } from "../../src/buy/pay.js";

const EVM_KEY = `0x${"11".repeat(32)}`;
const BASE = NETWORKS.base;
const TESTNET = NETWORKS["base-sepolia"];

/** @param {unknown} e @returns {string} */
const message = (e) => (e instanceof Error ? e.message : String(e));

/** @param {{ headers: Record<string, unknown> }[]} requests */
const signatures = (requests) =>
  requests.filter((r) => r.headers["payment-signature"] !== undefined);

/** @param {Record<string, unknown>} [over] */
const mainnetOffer = (over = {}) =>
  offer([
    accept({
      network: BASE.caip2,
      asset: BASE.usdc,
      extra: { name: "USD Coin", version: "2" },
      ...over,
    }),
  ]);

/** @param {Record<string, unknown>} [over] */
const testnetOffer = (over = {}) => offer([accept({ network: TESTNET.caip2, asset: TESTNET.usdc, ...over })]);

/** A 402 step carrying an offer, in the mock seller's script shape. @param {any} required */
const ask = (required) => ({ status: 402, required });

/**
 * A home with both profiles opened for this seller. The mainnet entry names
 * Base; the testnet entry keeps the v0.1 string form.
 * @param {{ url: string }} seller
 * @param {{ maxPerRequest?: string, dailyBudget?: string, mainnetAllow?: boolean, testnetAllow?: boolean }} [over]
 */
async function setup(seller, over = {}) {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  await initWallet(x, { import: true, input: EVM_KEY, networks: ["base"] });
  const host = new URL(seller.url).host;
  /** @param {string} profile @param {boolean} allowed @param {string} max */
  const write = (profile, allowed, max) => {
    const path = join(x, profile, POLICY_FILE);
    chmodSync(path, 0o600);
    writeFileSync(
      path,
      policyToJson({
        maxPerRequest: parseUsdc(max),
        dailyBudget: parseUsdc("1.00"),
        dailyCount: 10,
        confirmAbove: parseUsdc(max),
        allow: allowed
          ? profile === "mainnet"
            ? [{ host, network: "base" }]
            : [{ host }]
          : [],
      }),
    );
  };
  write("mainnet", over.mainnetAllow !== false, over.maxPerRequest ?? "0.05");
  write("testnet", over.testnetAllow !== false, "0.05");
  return { x, cleanup, host };
}

test("the mainnet profile pays a Base-mainnet offer and records it in mainnet/", async (t) => {
  const seller = await startMockSeller({ responses: [ask(mainnetOffer()), ask(mainnetOffer()), paid()] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const result = await pay({ url: `${seller.url}/paid`, home: x });
  assert.equal(result.paid, true);
  assert.equal(result.replay, false);
  assert.equal(signatures(seller.requests).length, 1);

  const rows = readRows(join(x, "mainnet"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "settled");
  assert.equal(rows[0].network, BASE.caip2);
  assert.equal(rows[0].asset, "USDC");
  assert.equal(readRows(join(x, "testnet")).length, 0);
});

test("the testnet profile refuses a Base-mainnet-only offer and names --testnet", async (t) => {
  const seller = await startMockSeller({ responses: [ask(mainnetOffer())] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await assert.rejects(pay({ profile: "testnet", url: `${seller.url}/paid`, home: x }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /--testnet/);
    assert.match(message(e), /testnet profile/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
  assert.equal(readRows(join(x, "testnet"))[0].status, "denied");
});

test("the mainnet profile refuses a testnet-only offer even when testnet allows the host", async (t) => {
  const seller = await startMockSeller({ responses: [ask(testnetOffer())] });
  const { x, cleanup, host } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));
  assert.match(readFileSync(join(x, "testnet", POLICY_FILE), "utf8"), new RegExp(host.replace(/\./g, "\\.")));

  await assert.rejects(pay({ url: `${seller.url}/paid`, home: x }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /--testnet/);
    assert.match(message(e), /mainnet profile/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
});

test("a mainnet network with the testnet USDC asset is denied", async (t) => {
  const seller = await startMockSeller({ responses: [ask(mainnetOffer({ asset: TESTNET.usdc }))] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await assert.rejects(pay({ url: `${seller.url}/paid`, home: x }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /not that chain's USDC/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
});

test("a closed mainnet policy denies by price before anything is signed", async (t) => {
  const seller = await startMockSeller({ responses: [ask(mainnetOffer())] });
  const { x, cleanup } = await setup(seller, { maxPerRequest: "0.00" });
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await assert.rejects(pay({ url: `${seller.url}/paid`, home: x }), (e) => {
    assert.ok(e instanceof PolicyError);
    assert.match(message(e), /maxPerRequest/);
    return true;
  });
  assert.equal(signatures(seller.requests).length, 0);
  assert.equal(readRows(join(x, "mainnet"))[0].status, "denied");
});

test("a testnet payment leaves the mainnet day totals untouched", async (t) => {
  const seller = await startMockSeller({ responses: [ask(testnetOffer()), ask(testnetOffer()), paid()] });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x });

  assert.deepEqual(dayTotals(readRows(join(x, "mainnet")), new Date()), { spent: 0n, count: 0 });
  assert.equal(dayTotals(readRows(join(x, "testnet")), new Date()).count, 1);
});

test("the same idempotency key in both profiles is two independent payments", async (t) => {
  const seller = await startMockSeller({
    responses: [ask(testnetOffer()), ask(testnetOffer()), paid(), ask(mainnetOffer()), ask(mainnetOffer()), paid()],
  });
  const { x, cleanup } = await setup(seller);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const first = await pay({ profile: "testnet", url: `${seller.url}/paid`, home: x, idempotencyKey: "shared" });
  const second = await pay({ url: `${seller.url}/paid`, home: x, idempotencyKey: "shared" });

  assert.equal(first.replay, false);
  assert.equal(second.replay, false);
  assert.equal(readRows(join(x, "testnet")).length, 1);
  assert.equal(readRows(join(x, "mainnet")).length, 1);
  for (const dir of ["testnet", "mainnet"]) {
    const [row] = readRows(join(x, dir));
    assert.equal(row.status, "settled");
    assert.equal(row.idempotencyKey, "shared");
  }
});