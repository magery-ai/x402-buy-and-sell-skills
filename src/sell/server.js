// `server.js`: one paid catch-all that proxies to the configured
// target, a free /healthz, and a local sales.jsonl after settlement. Price and
// payTo come only from x402.sell.json, validated again here before binding.
import express from "express";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { x402ResourceServer } from "@x402/core/server";
import { paymentMiddleware } from "@x402/express";
import { loadSellConfig, SellConfigError } from "./config.js";
import { facilitatorFor, facilitatorSpec } from "./cdp.js";
import { forwardTarget, ForwardError } from "./forward.js";
import { SELL_NETWORKS, serverSchemeFor } from "./networks.js";
import { validateSellConfig } from "./validate.js";

/** @typedef {import("./config.js").SellConfig} SellConfig */

/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));

/** @param {import("node:http").IncomingHttpHeaders} headers @returns {Record<string, string>} */
function stringHeaders(headers) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, value] of Object.entries(headers)) if (typeof value === "string") out[name] = value;
  return out;
}

/** @param {import("@x402/core/server").SettleResultContext} c */
function recordSale(c) {
  const line = {
    ts: new Date().toISOString(),
    transaction: c.result.transaction,
    network: c.result.network,
    amount: c.requirements.amount,
    payTo: c.requirements.payTo,
    payer: c.result.payer ?? null,
  };
  appendFileSync("sales.jsonl", `${JSON.stringify(line)}\n`);
}

/** @param {SellConfig} config @returns {Promise<void>} */
export async function main(config) {
  await validateSellConfig(config);
  const spec = facilitatorSpec({ network: config.network, env: process.env });
  const resourceServer = new x402ResourceServer(await facilitatorFor(spec)).register(
    SELL_NETWORKS[config.network].caip2,
    serverSchemeFor(config.network),
  );
  resourceServer.onAfterSettle(async (context) => recordSale(context));

  const app = express();
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });
  app.use(express.raw({ type: () => true, limit: "10mb" }));
  const accepts = { scheme: "exact", price: config.price, network: SELL_NETWORKS[config.network].caip2, payTo: config.payTo, maxTimeoutSeconds: 60 };
  const route = { accepts, ...(config.description === undefined ? {} : { description: config.description }) };
  app.use(paymentMiddleware({ "*": route }, resourceServer));
  app.use(async (req, res) => {
    try {
      const result = await forwardTarget(config.target, {
        method: req.method,
        url: req.originalUrl,
        headers: stringHeaders(req.headers),
        body: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      });
      res.status(result.status);
      for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
      res.end(result.body);
    } catch (e) {
      res.status(e instanceof ForwardError ? e.status : 502).type("text/plain").send(msg(e));
    }
  });

  const port = Number(process.env.PORT ?? "3000");
  const host = process.env.HOST ?? "0.0.0.0";
  await new Promise((res, rej) => {
    const server = app.listen(port, host, () => {
      const address = /** @type {import("node:net").AddressInfo} */ (server.address());
      console.log(`listening on http://${host}:${address.port}`);
      res(undefined);
    });
    server.on("error", rej);
  });
}

/** The direct `node server.js --config …` entry point (npm start). */
async function cli() {
  const at = process.argv.indexOf("--config");
  const path = at === -1 ? undefined : process.argv[at + 1];
  if (path === undefined || path === "") {
    console.error("Usage: node server.js --config x402.sell.json");
    return 5;
  }
  try {
    await main(loadSellConfig(path));
    return 0;
  } catch (e) {
    console.error(`paid-api: ${msg(e)}`);
    return e instanceof SellConfigError ? 5 : 1;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await cli();