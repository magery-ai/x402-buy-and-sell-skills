// The seller config: exactly five top-level keys, and a typo is
// an error, never a default. `target` is a loopback URL, a public URL with
// recorded consent, or an argv command; nothing else is configurable.
// Copied verbatim into paid-api/, so it imports only ./networks.js and pins.

import { readFileSync } from "node:fs";
import { isAddress } from "viem";
import { SELL_NETWORKS, SELL_NETWORK_NAMES } from "./networks.js";

/** @typedef {{ type: "url", url: string, allowPublic?: boolean } | { type: "cmd", argv: string[] }} SellTarget */
/**
 * @typedef {{
 *   price: string, payTo: string, network: import("./networks.js").SellNetwork,
 *   description?: string, target: SellTarget
 * }} SellConfig
 */

export class SellConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "SellConfigError";
  }
}
const KEYS = new Set(["price", "payTo", "network", "description", "target"]);
/** @type {Record<"url" | "cmd", Set<string>>} */
const TARGET_KEYS = { url: new Set(["type", "url", "allowPublic"]), cmd: new Set(["type", "argv"]) };
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const DECIMAL = /^(\d+)(?:\.(\d{1,6}))?$/;
const MAX_DESCRIPTION = 200;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Micro-USDC, without importing the buy-side parser: this file ships alone.
 * @param {unknown} price @returns {bigint}
 */
export function parsePrice(price) {
  const m = typeof price === "string" ? DECIMAL.exec(price) : null;
  if (m === null) throw new SellConfigError(`price must be a USDC amount with at most 6 decimals, got ${JSON.stringify(price)}`);
  const micro = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
  if (micro <= 0n) throw new SellConfigError(`price must be greater than zero, got ${JSON.stringify(price)}`);
  return micro;
}
/** @param {unknown} value @param {string} where @returns {SellTarget} */
function parseTarget(value, where) {
  if (!isObject(value)) throw new SellConfigError(`${where}: target must be an object`);
  const type = value.type;
  if (type !== "url" && type !== "cmd") throw new SellConfigError(`${where}: target.type must be "url" or "cmd"`);
  for (const key of Object.keys(value)) {
    if (!TARGET_KEYS[type].has(key)) throw new SellConfigError(`${where}: unknown key target.${key}`);
  }
  if (type === "cmd") {
    const argv = value.argv;
    if (!Array.isArray(argv)) throw new SellConfigError(`${where}: target.argv must be an array of strings`);
    if (argv.length === 0 || argv.some((a) => typeof a !== "string" || a === "")) {
      throw new SellConfigError(`${where}: target.argv must be non-empty strings`);
    }
    return { type: "cmd", argv: /** @type {string[]} */ (argv) };
  }
  const raw = value.url;
  if (typeof raw !== "string" || raw === "") throw new SellConfigError(`${where}: target.url must be a non-empty string`);
  /** @type {URL} */
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new SellConfigError(`${where}: target.url is not a URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new SellConfigError(`${where}: target.url must be http or https`);
  if (url.username !== "" || url.password !== "") throw new SellConfigError(`${where}: target.url carries credentials`);
  if (value.allowPublic !== undefined && typeof value.allowPublic !== "boolean") throw new SellConfigError(`${where}: target.allowPublic must be a boolean`);
  if (!LOOPBACK.has(url.hostname.toLowerCase()) && value.allowPublic !== true) {
    throw new SellConfigError(`${where}: target ${url.origin} is public; rerun with --allow-public-target to record target.allowPublic: true`);
  }
  return { type: "url", url: raw, ...(value.allowPublic === undefined ? {} : { allowPublic: value.allowPublic }) };
}

/**
 * The pure shape check, used by `wrap` before it writes and by the server at
 * startup. It does not touch the network.
 * @param {unknown} value @param {string} [where] @returns {SellConfig}
 */
export function parseSellConfig(value, where = "config") {
  if (!isObject(value)) throw new SellConfigError(`${where}: config must be a JSON object`);
  for (const key of Object.keys(value)) {
    if (!KEYS.has(key)) throw new SellConfigError(`${where}: unknown key ${key}`);
  }
  const price = value.price;
  parsePrice(price);
  const payTo = value.payTo;
  if (typeof payTo !== "string" || payTo === "") throw new SellConfigError(`${where}: payTo must be a non-empty string`);
  const network = value.network;
  if (typeof network !== "string" || !SELL_NETWORK_NAMES.includes(/** @type {any} */ (network))) {
    throw new SellConfigError(`${where}: network must be one of ${SELL_NETWORK_NAMES.join(", ")}`);
  }
  const sellNetwork = /** @type {import("./networks.js").SellNetwork} */ (network);
  if (SELL_NETWORKS[sellNetwork].caip2.startsWith("eip155:") && !isAddress(payTo, { strict: true })) {
    throw new SellConfigError(`${where}: payTo ${payTo} is not a checksummed EIP-55 address`);
  }
  const description = value.description;
  const badDescription = typeof description !== "string" || description.length > MAX_DESCRIPTION || /[\r\n]/.test(description);
  if (description !== undefined && badDescription) throw new SellConfigError(`${where}: description must be one line`);
  return {
    price: /** @type {string} */ (price),
    payTo,
    network: sellNetwork,
    ...(description === undefined ? {} : { description }),
    target: parseTarget(value.target, where),
  };
}

/** @param {string} path @returns {SellConfig} */
export function loadSellConfig(path) {
  /** @type {string} */
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new SellConfigError(`${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  /** @type {unknown} */
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SellConfigError(`${path}: not valid JSON`);
  }
  return parseSellConfig(value, path);
}