// `mcp.js`: one paid MCP tool. The caller pays inside the tool
// call; the handler then calls the target once through forward.js, never the
// local paid HTTP endpoint. Same config, same consent, same filtering.
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPaymentWrapper } from "@x402/mcp";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { z } from "zod";
import { loadSellConfig, SellConfigError, validateSellConfig } from "./config.js";
import { forwardTarget } from "./forward.js";

/** @typedef {import("./config.js").SellConfig} SellConfig */

const DEFAULT_FACILITATOR = "https://x402.org/facilitator";
const TOOL = "fetch_target";
/** @type {Record<SellConfig["network"], { caip2: `${string}:${string}`, scheme: () => import("@x402/core/types").SchemeNetworkServer }>} */
const NETWORKS = {
  "base-sepolia": { caip2: "eip155:84532", scheme: () => new ExactEvmScheme() },
  "solana-devnet": { caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", scheme: () => new ExactSvmScheme() },
};

/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));

/** The facilitator is fixed for v0.1; the env override lets a test answer
 * verify/settle without a chain. An invalid URL is a config error. */
function facilitatorUrl() {
  const raw = process.env.X402_FACILITATOR_URL ?? DEFAULT_FACILITATOR;
  /** @type {URL} */
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new SellConfigError("X402_FACILITATOR_URL is not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new SellConfigError("X402_FACILITATOR_URL must be http(s)");
  return url.toString().replace(/\/$/, "");
}

/** @param {SellConfig} config @returns {Promise<void>} */
export async function main(config) {
  await validateSellConfig(config);
  const network = NETWORKS[config.network];
  const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitatorUrl() })).register(
    network.caip2,
    network.scheme(),
  );
  await resourceServer.initialize();
  const accepts = await resourceServer.buildPaymentRequirements({
    scheme: "exact",
    network: network.caip2,
    payTo: config.payTo,
    price: config.price,
    maxTimeoutSeconds: 60,
  });
  const paid = createPaymentWrapper(resourceServer, {
    accepts,
    resource: {
      url: `mcp://tool/${TOOL}`,
      description: config.description ?? "Forward one request to the seller's target",
    },
    hooks: {
      onAfterSettlement: ({ settlement, paymentRequirements }) => {
        const line = {
          ts: new Date().toISOString(),
          transaction: settlement.transaction,
          network: settlement.network,
          amount: paymentRequirements.amount,
          payTo: paymentRequirements.payTo,
          payer: settlement.payer ?? null,
        };
        appendFileSync("sales.jsonl", `${JSON.stringify(line)}\n`);
      },
    },
  });

  const server = new McpServer({ name: "paid-api", version: "0.1.0" });
  server.registerTool(
    TOOL,
    {
      description: "Forward one request to the configured target. Payment is required.",
      inputSchema: {
        path: z.string().default("/"),
        method: z.string().default("GET"),
        headers: z.record(z.string(), z.string()).optional(),
        bodyBase64: z.string().optional(),
      },
    },
    paid(async (args) => {
      try {
        const result = await forwardTarget(config.target, {
          method: args.method,
          url: args.path,
          headers: args.headers ?? {},
          body: args.bodyBase64 === undefined ? Buffer.alloc(0) : Buffer.from(args.bodyBase64, "base64"),
        });
        return {
          content: [{ type: "text", text: result.body.toString("utf8") }],
          structuredContent: { status: result.status, headers: result.headers },
        };
      } catch (e) {
        // A failed forward must not settle: isError cancels settlement.
        return { content: [{ type: "text", text: msg(e) }], isError: true };
      }
    }),
  );
  await server.connect(new StdioServerTransport());
}

/** The direct `node mcp.js --config …` entry point (npm run mcp). */
async function cli() {
  const at = process.argv.indexOf("--config");
  const path = at === -1 ? undefined : process.argv[at + 1];
  if (path === undefined || path === "") {
    console.error("Usage: node mcp.js --config x402.sell.json");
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