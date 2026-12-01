// One table for every network the seller can charge on. The CAIP-2, the
// Solana USDC mint and the default RPC are written down once: config
// validation, the ATA check, the resource server and the generated README all
// read them from here.
//
// `X402_RPC_URL` is read only in rpcFor, and it is transport only. The CAIP-2,
// the USDC asset/mint and the EIP-712 domain below never move with it.
//
// Copied verbatim into paid-api/, so it imports only the two scheme packages
// that project already depends on.

import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";

/** @typedef {"base"|"solana"|"base-sepolia"|"solana-devnet"} SellNetwork */
/** @typedef {{ label: string, caip2: `${string}:${string}`, mint: string | null, rpc: string | null }} SellNetworkInfo */

/** @type {Record<SellNetwork, SellNetworkInfo>} */
export const SELL_NETWORKS = {
  base: { label: "Base mainnet", caip2: "eip155:8453", mint: null, rpc: null },
  solana: {
    label: "Solana mainnet",
    caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    rpc: "https://api.mainnet-beta.solana.com",
  },
  "base-sepolia": { label: "Base Sepolia", caip2: "eip155:84532", mint: null, rpc: null },
  "solana-devnet": {
    label: "Solana Devnet",
    caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    rpc: "https://api.devnet.solana.com",
  },
};

export const SELL_NETWORK_NAMES = /** @type {SellNetwork[]} */ (Object.keys(SELL_NETWORKS));

const MAINNET = new Set(/** @type {SellNetwork[]} */ (["base", "solana"]));

/** @param {SellNetwork} name @returns {boolean} */
export function isMainnet(name) {
  return MAINNET.has(name);
}

/**
 * The RPC to ask about a Solana ATA. An EVM network has no RPC, so asking is a
 * programming error rather than a silent empty answer.
 * @param {SellNetwork} name @returns {string}
 */
export function rpcFor(name) {
  const { rpc } = SELL_NETWORKS[name];
  if (rpc === null) throw new Error(`${name} is an EVM network; it has no RPC`);
  const override = process.env.X402_RPC_URL;
  return override === undefined || override === "" ? rpc : override;
}

/**
 * The server scheme for a network. SVM is given the network's RPC so
 * `enhancePaymentRequirements` can embed a recent blockhash: a facilitator
 * that simulates on its own node never sees the buyer's blockhash, and a
 * valid payment then fails with `BlockhashNotFound`.
 * @param {SellNetwork} name @returns {import("@x402/core/types").SchemeNetworkServer}
 */
export function serverSchemeFor(name) {
  if (SELL_NETWORKS[name].caip2.startsWith("eip155:")) return new ExactEvmScheme();
  return new ExactSvmScheme({ rpcUrl: rpcFor(name) });
}