// Solana USDC destination checks for the seller. `payTo` is an
// owner public key, not a token account: payers credit the associated token
// account derived from owner + mint, so an owner whose ATA does not exist can
// never be paid. The check is read-only JSON-RPC; no key, no transaction.
//
// Copied verbatim into paid-api/, so it imports only @solana/kit.

import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";

export const DEFAULT_RPC = "https://api.devnet.solana.com";
/** Devnet USDC. */
export const USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/**
 * The associated token account address for `owner` and `mint`.
 * @param {string} owner
 * @param {string} [mint]
 * @returns {Promise<string>}
 */
export async function deriveAta(owner, mint = USDC_MINT) {
  const enc = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: address(ATA_PROGRAM),
    seeds: [enc.encode(address(owner)), enc.encode(address(TOKEN_PROGRAM)), enc.encode(address(mint))],
  });
  return address(ata);
}

/**
 * `getAccountInfo` of the ATA; null means the account was never created.
 * @param {string} rpcUrl
 * @param {string} ata
 * @returns {Promise<boolean>}
 */
export async function ataExists(rpcUrl, ata) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [ata, { encoding: "base64" }] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`RPC ${rpcUrl} answered ${response.status}`);
  /** @type {any} */
  const json = await response.json();
  if (json.error) throw new Error(`RPC ${rpcUrl}: ${json.error.message ?? "error"}`);
  return json.result?.value !== null && json.result?.value !== undefined;
}