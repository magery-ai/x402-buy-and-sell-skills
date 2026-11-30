// Which key signs a payment on which chain. One selected
// network, one signer: the SDK is registered for exactly the chain we chose,
// so its second look at the offer cannot select another one.
//
// A missing key is a setup problem, not a denial, so it is a plain Error the
// CLI turns into exit 5 — and it names the init command that creates it.

import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import { ExactSvmScheme } from "@x402/svm";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { privateKeyToAccount } from "viem/accounts";
import { NETWORKS } from "./pay-offer.js";

/** @typedef {import("./wallet.js").Wallets} Wallets */

/**
 * @param {string} caip2
 * @param {Wallets} wallets
 * @returns {Promise<any>}
 */
export async function schemeFor(caip2, wallets) {
  if (caip2 === NETWORKS["base-sepolia"].caip2) {
    if (wallets.evm === undefined) throw new Error("no evm key; run x402-buy init --networks base-sepolia");
    return new ExactEvmScheme(toClientEvmSigner(privateKeyToAccount(wallets.evm.privateKey)));
  }
  if (wallets.svm === undefined) throw new Error("no solana key; run x402-buy init --networks solana-devnet");
  return new ExactSvmScheme(await createKeyPairSignerFromBytes(wallets.svm.secret));
}