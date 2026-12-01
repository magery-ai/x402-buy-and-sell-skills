// @ts-check
// The signature is the money. Decode the header the seller received and verify
// it against the Base mainnet USDC EIP-712 domain; then prove that an RPC
// override is transport only and never rewrites the signed domain or asset.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyTypedData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { makeHome } from "../helpers/tmp-home.js";
import { accept, offer, paid, startMockSeller } from "../helpers/mock-seller.js";
import { NETWORKS } from "../../src/buy/networks.js";
import { selectAccept } from "../../src/buy/pay-offer.js";
import { POLICY_FILE, policyToJson } from "../../src/shared/policy.js";
import { parseUsdc } from "../../src/shared/amount.js";
import { initWallet } from "../../src/buy/wallet.js";
import { pay } from "../../src/buy/pay.js";

const EVM_KEY = `0x${"11".repeat(32)}`;
const SIGNER = privateKeyToAccount(/** @type {`0x${string}`} */ (EVM_KEY)).address;
const BASE = NETWORKS.base;

const TRANSFER = /** @type {const} */ ({
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
});

/** @param {string} host */
async function setup(host) {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  await initWallet(x, { import: true, input: EVM_KEY, networks: ["base"] });
  const path = join(x, "mainnet", POLICY_FILE);
  chmodSync(path, 0o600);
  writeFileSync(
    path,
    policyToJson({
      maxPerRequest: parseUsdc("0.05"),
      dailyBudget: parseUsdc("1.00"),
      dailyCount: 10,
      confirmAbove: parseUsdc("0.05"),
      allow: [{ host, network: "base" }],
    }),
  );
  return { x, cleanup };
}

/** @param {{ headers: Record<string, unknown> }[]} requests */
function signedPayload(requests) {
  const signed = requests.filter((r) => r.headers["payment-signature"] !== undefined);
  assert.equal(signed.length, 1, "exactly one request carries the payment signature");
  return JSON.parse(Buffer.from(/** @type {string} */ (signed[0].headers["payment-signature"]), "base64").toString());
}

const baseOffer = () => offer([
  accept({
    network: BASE.caip2,
    asset: BASE.usdc,
    extra: { name: "USD Coin", version: "2" },
  }),
]);

/** @param {any} payload */
async function assertBaseDomain(payload) {
  const { authorization, signature } = payload.payload;
  assert.equal(
    await verifyTypedData({
      address: SIGNER,
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: /** @type {`0x${string}`} */ (BASE.usdc) },
      types: TRANSFER,
      primaryType: "TransferWithAuthorization",
      message: authorization,
      signature,
    }),
    true,
  );
  assert.equal(payload.accepted.network, BASE.caip2);
  assert.equal(payload.accepted.asset, BASE.usdc);
}

test("a Base-mainnet payment signs the Base USDC EIP-712 domain", async (t) => {
  const seller = await startMockSeller({ responses: [{ status: 402, required: baseOffer() }, { status: 402, required: baseOffer() }, paid()] });
  const { x, cleanup } = await setup(new URL(seller.url).host);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const result = await pay({ url: `${seller.url}/paid`, home: x });
  assert.equal(result.paid, true);
  await assertBaseDomain(signedPayload(seller.requests));
});

test("X402_RPC_URL does not change the signed domain or asset", async (t) => {
  const saved = process.env.X402_RPC_URL;
  process.env.X402_RPC_URL = "http://127.0.0.1:9";
  try {
    const seller = await startMockSeller({ responses: [{ status: 402, required: baseOffer() }, { status: 402, required: baseOffer() }, paid()] });
    const { x, cleanup } = await setup(new URL(seller.url).host);
    t.after(() => Promise.all([seller.close(), cleanup()]));

    const result = await pay({ url: `${seller.url}/paid`, home: x });
    assert.equal(result.paid, true);
    await assertBaseDomain(signedPayload(seller.requests));
  } finally {
    if (saved === undefined) delete process.env.X402_RPC_URL;
    else process.env.X402_RPC_URL = saved;
  }
});

test("Solana selection uses the table's mint even with a bogus RPC override", () => {
  const saved = process.env.X402_RPC_URL;
  process.env.X402_RPC_URL = "http://127.0.0.1:9";
  try {
    const url = new URL("http://127.0.0.1:4021/paid");
    const declaration = offer([
      accept({ network: NETWORKS.solana.caip2, asset: NETWORKS.solana.usdc, extra: { feePayer: SIGNER } }),
    ]);
    const policy = /** @type {import("../../src/shared/types.js").Policy} */ ({ maxPerRequest: 0n, dailyBudget: 0n, dailyCount: 0, confirmAbove: 0n, allow: [{ host: "127.0.0.1:4021", network: "solana" }] });
    const selected = selectAccept(declaration, { policy, url, profile: "mainnet" });
    assert.equal(selected.asset, NETWORKS.solana.usdc);
    assert.equal(selected.network, NETWORKS.solana.caip2);
  } finally {
    if (saved === undefined) delete process.env.X402_RPC_URL;
    else process.env.X402_RPC_URL = saved;
  }
});