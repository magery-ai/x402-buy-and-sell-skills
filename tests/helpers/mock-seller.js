// A scripted x402 seller for the pay tests: no chain, no facilitator, just the
// HTTP shape. Each request consumes the next scripted step, so a test can vary
// the offer between the probe and the request the SDK retries, and can assert
// exactly how many requests were made and which of them carried a signature.

import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

export const CAIP2 = "eip155:84532";
export const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
/** A valid EIP-55 address, so it can also be used as a policy pin. */
export const PAY_TO = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";

/**
 * @param {Partial<{ scheme: string, network: string, asset: string, amount: string, payTo: string, maxTimeoutSeconds: number, extra: Record<string, unknown> }>} [over]
 * @returns {any}
 */
export function accept(over = {}) {
  return {
    scheme: "exact",
    network: CAIP2,
    asset: USDC,
    amount: "10000",
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    // name/version are the EIP-712 domain of the USDC contract; the EVM scheme
    // refuses to sign EIP-3009 without them, so a realistic offer carries them.
    extra: { name: "USDC", version: "2" },
    ...over,
  };
}

/**
 * @param {any[]} accepts
 * @param {number} [version]
 * @returns {any}
 */
export function offer(accepts, version = 2) {
  return {
    x402Version: version,
    resource: { url: "http://seller.test/paid", description: "test", mimeType: "application/json" },
    accepts,
  };
}

/** @param {Record<string, unknown>} [over] */
export function paid(over = {}) {
  return { status: 200, settle: { success: true, transaction: "0xsettled", network: CAIP2 }, body: '{"ok":true}', ...over };
}

/** @param {unknown} value @returns {string} */
export const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64");

/**
 * @typedef {{
 *   status?: number, required?: unknown, settle?: unknown, headers?: Record<string,string>,
 *   body?: string, delayMs?: number, drop?: boolean
 * }} Step
 */

/**
 * @param {{ responses?: Step[] }} [script]
 * @returns {Promise<{
 *   url: string,
 *   requests: { url: string, method: string, headers: Record<string, unknown>, body: string, paid: boolean }[],
 *   close: () => Promise<void>
 * }>}
 */
export async function startMockSeller(script = {}) {
  /** @type {Step[]} */
  const queue = [...(script.responses ?? [{ status: 402, required: offer([accept()]) }, { status: 402, required: offer([accept()]) }, paid()])];
  /** @type {{ url: string, method: string, headers: Record<string, unknown>, body: string, paid: boolean }[]} */
  const requests = [];

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    requests.push({
      url: req.url ?? "/",
      method: req.method ?? "GET",
      headers: req.headers,
      body,
      paid: req.headers["payment-signature"] !== undefined,
    });

    const step = queue.shift() ?? { status: 500, body: "mock: script exhausted" };
    if (step.delayMs) await sleep(step.delayMs);
    if (step.drop) {
      res.destroy();
      return;
    }
    /** @type {Record<string, string>} */
    const headers = { ...step.headers };
    if (step.required !== undefined) headers["PAYMENT-REQUIRED"] = b64(step.required);
    if (step.settle !== undefined) headers["PAYMENT-RESPONSE"] = b64(step.settle);
    if (step.body !== undefined && headers["content-type"] === undefined) headers["content-type"] = "application/json";
    try {
      res.writeHead(step.status ?? 200, headers);
      res.end(step.body ?? "");
    } catch {
      /* the client timed out and destroyed the socket; nothing to report */
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}