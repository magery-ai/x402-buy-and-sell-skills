// The typed prompt at a mainnet wrap. It shares the rule with the buyer's
// approval: the answer is the price, not "y", because a confirmation that can
// be typed by reflex is not a check. Only public values are printed — the
// payTo address, the price and the target — never a key or a credential.
//
// Not copied into paid-api/: this runs once, at wrap time.

import { isMainnet, SELL_NETWORK_NAMES, SELL_NETWORKS } from "./networks.js";
import { parsePrice } from "./config.js";
import { isTTY, readLine } from "../shared/tty.js";

/** @typedef {import("./config.js").SellConfig} SellConfig */
/** @typedef {import("./networks.js").SellNetwork} SellNetwork */

/**
 * `--accept-real-money` is the non-interactive path, and only for a mainnet
 * wrap where price and payTo were typed explicitly on the command line.
 * @param {string} network
 * @param {string | undefined} price
 * @param {string | undefined} payTo
 * @returns {true}
 */
export function acceptRealMoneyFlag(network, price, payTo) {
  if (!SELL_NETWORK_NAMES.includes(/** @type {SellNetwork} */ (network)) || !isMainnet(/** @type {SellNetwork} */ (network))) {
    throw new Error("--accept-real-money is only valid on a mainnet network (base or solana)");
  }
  if (price === undefined) throw new Error("--accept-real-money requires an explicit --price");
  if (payTo === undefined) throw new Error("--accept-real-money requires an explicit --pay-to");
  return true;
}

/**
 * @param {string} price
 * @param {string} network
 * @param {{ payTo: string, target: SellConfig["target"] }} details
 * @param {NodeJS.ReadStream} [input]
 * @returns {Promise<boolean>}
 */
export async function confirmWrap(price, network, details, input = process.stdin) {
  if (!isTTY(input)) return false;
  const target = details.target.type === "url" ? details.target.url : details.target.argv.join(" ");
  process.stderr.write(
    `\nStart accepting real USDC on ${SELL_NETWORKS[/** @type {SellNetwork} */ (network)].label}\n` +
      `${price} USDC per request\nto ${details.payTo}\nfor ${target}\nType the price to approve: `,
  );
  try {
    return parsePrice((await readLine(input)).trim()) === parsePrice(price);
  } catch {
    return false;
  }
}