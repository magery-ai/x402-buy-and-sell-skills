// Network-dependent seller checks, split out of config.js so both files stay
// inside the audit limit. A Solana owner must be able to receive USDC: payers
// credit the ATA derived from owner + that network's mint, so a missing ATA
// means the seller can never be paid. Read-only JSON-RPC; no key, no
// transaction.
//
// Copied verbatim into paid-api/, so it imports only sibling templates.

import { parseSellConfig, SellConfigError } from "./config.js";
import { SELL_NETWORKS, rpcFor } from "./networks.js";
import { ataExists, deriveAta } from "./solana.js";

/** @typedef {import("./config.js").SellConfig} SellConfig */

/**
 * @param {SellConfig} c
 * @param {(owner: string, mint: string) => Promise<boolean>} [probe]
 * @returns {Promise<void>}
 */
export async function validateSellConfig(c, probe) {
  const config = parseSellConfig(c);
  if (!SELL_NETWORKS[config.network].caip2.startsWith("solana:")) return;
  const mint = /** @type {string} */ (SELL_NETWORKS[config.network].mint);
  /** @type {string} */
  let ata;
  try {
    ata = await deriveAta(config.payTo, mint);
  } catch {
    throw new SellConfigError(`config: payTo ${config.payTo} is not a base58-encoded 32-byte Solana address`);
  }
  const exists = probe === undefined ? await ataExists(rpcFor(config.network), ata) : await probe(config.payTo, mint);
  if (!exists) {
    throw new SellConfigError(
      `config: the USDC token account ${ata} for ${config.payTo} does not exist; create it for ~0.002 SOL, then rerun`,
    );
  }
}