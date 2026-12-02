// `wrap`: validate everything, then write a project that is a
// copy of the templates in this repo plus five small generated files. No logic is
// generated, so a reviewer can hash-compare every .js against src/sell/.
//
// package.json and jsconfig.json are built from constants here rather than
// read from a sample, so a template that starts importing a package cannot
// ship an unlisted dependency and the typecheck flags cannot drift.

import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSellConfig } from "./config.js";
import { facilitatorSpec } from "./cdp.js";
import { JSCONFIG, readme } from "./generated.js";
import { isMainnet } from "./networks.js";
import { validateSellConfig } from "./validate.js";

/** @typedef {import("./config.js").SellConfig} SellConfig */

/** A mainnet wrap a human did not approve. The CLI maps it to exit 3. */
export class WrapApprovalDenied extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "WrapApprovalDenied";
  }
}

const JS = ["cdp.js", "config.js", "forward.js", "mcp.js", "networks.js", "payai.js", "server.js", "solana.js", "validate.js"];
const FILES = ["README.md", ...JS, "jsconfig.json", "package.json", "x402.sell.json"].sort();
const TEMPLATES = dirname(fileURLToPath(import.meta.url));
const PIN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;


/**
 * Every module specifier in a template, static or dynamic. `import("./x.js")`
 * in a JSDoc comment counts too, and is checked like a runtime import.
 * @param {string} text @returns {string[]}
 */
function specifiers(text) {
  const re = /\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
  return [...text.matchAll(re)].map((m) => m[1]);
}

/** @param {string} spec @returns {string} */
function packageOf(spec) {
  return spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
}

/**
 * Exact pins for the bare packages the templates import, taken from this
 * package's own lockstep versions.
 * @param {string[]} names
 * @returns {Record<string, string>}
 */
export function dependenciesFor(names) {
  /** @type {Record<string, string>} */
  const pinned = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).dependencies ?? {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const name of [...new Set(names)].sort()) {
    const version = pinned[name];
    if (version === undefined) throw new Error(`the templates import ${name}, but this package pins no version for it`);
    if (!PIN.test(version)) throw new Error(`${name}@${version} is not an exact pin`);
    out[name] = version;
  }
  return out;
}

/** @returns {string} */
function packageJson() {
  const imports = JS.flatMap((name) => specifiers(readFileSync(join(TEMPLATES, name), "utf8")));
  const bare = imports.filter((s) => !s.startsWith("node:") && !s.startsWith(".")).map(packageOf);
  return `${JSON.stringify(
    {
      name: "paid-api",
      private: true,
      type: "module",
      engines: { node: ">=22.18.0" },
      scripts: {
        start: "node server.js --config x402.sell.json",
        mcp: "node mcp.js --config x402.sell.json",
      },
      dependencies: dependenciesFor(bare),
    },
    null,
    2,
  )}\n`;
}

/**
 * @param {{
 *   target: SellConfig["target"], price: string, payTo: string,
 *   network: string, out?: string, description?: string,
 *   allowPublicTarget?: boolean,
 *   acceptRealMoney?: boolean,
 *   confirm?: (price: string, network: string) => Promise<boolean>,
 *   probe?: (owner: string, mint: string) => Promise<boolean>
 * }} opts
 * @returns {Promise<{ dir: string, files: string[] }>}
 */
export async function wrap(opts) {
  const target =
    opts.allowPublicTarget === true && opts.target.type === "url" ? { ...opts.target, allowPublic: true } : opts.target;
  const config = parseSellConfig({
    price: opts.price,
    payTo: opts.payTo,
    network: opts.network,
    ...(opts.description === undefined ? {} : { description: opts.description }),
    target,
  });
  await validateSellConfig(config, opts.probe);
  // The real-money gate runs before the facilitator lookup: with no human to
  // ask, a mainnet wrap fails as "not approved", not as a credentials error.
  if (isMainnet(config.network) && opts.acceptRealMoney !== true) {
    const approved = opts.confirm === undefined ? false : await opts.confirm(config.price, config.network);
    if (!approved) {
      throw new WrapApprovalDenied(
        `mainnet wrap was not approved: rerun in a terminal and type the price, or pass --accept-real-money with explicit --price and --pay-to`,
      );
    }
  }
  // Resolve the facilitator before writing: a mainnet wrap with no CDP
  // credentials must fail here, not on the first buyer's settle.
  facilitatorSpec({ network: config.network, env: process.env });

  const outDir = resolve(opts.out ?? "paid-api");
  if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new Error(`${outDir} already exists and is not empty`);
  mkdirSync(dirname(outDir), { recursive: true });
  const tmp = mkdtempSync(join(dirname(outDir), `.${basename(outDir)}-`));
  try {
    for (const name of JS) copyFileSync(join(TEMPLATES, name), join(tmp, name));
    writeFileSync(join(tmp, "x402.sell.json"), `${JSON.stringify(config, null, 2)}\n`);
    writeFileSync(join(tmp, "package.json"), packageJson());
    writeFileSync(join(tmp, "jsconfig.json"), `${JSON.stringify(JSCONFIG, null, 2)}\n`);
    writeFileSync(join(tmp, "README.md"), readme(config));
    if (existsSync(outDir)) rmdirSync(outDir);
    renameSync(tmp, outDir);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return { dir: outDir, files: FILES };
}