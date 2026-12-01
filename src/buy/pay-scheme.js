// Which key signs a payment on which chain. One selected
// network, one signer: the SDK is registered for exactly the chain we chose,
// so its second look at the offer cannot select another one.
//
// A missing key is a setup problem, not a denial, so it is a plain Error the
// CLI turns into exit 5 — and it names the init command that creates it.
//
// X402_RPC_URL is transport only. It may change which endpoint supplies a
// Solana blockhash, never the CAIP-2, the USDC mint or the EIP-712 domain:
// those come from networks.js and from the seller's signed requirements.

import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import { ExactSvmScheme } from "@x402/svm";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { privateKeyToAccount } from "viem/accounts";
import { familyOf, networkName } from "./networks.js";

/** @typedef {import("./wallet.js").Wallets} Wallets */

/**
 * @param {string} caip2
 * @param {Wallets} wallets
 * @returns {Promise<any>}
 */
export async function schemeFor(caip2, wallets) {
  const name = networkName(caip2);
  if (name === undefined) throw new Error(`unknown network ${caip2}; this client pays only its four-network table`);
  if (familyOf(name) === "evm") {
    if (wallets.evm === undefined) throw new Error(`no evm key; run x402-buy init --networks ${name}`);
    return new ExactEvmScheme(toClientEvmSigner(privateKeyToAccount(wallets.evm.privateKey)));
  }
  if (wallets.svm === undefined) throw new Error(`no solana key; run x402-buy init --networks ${name}`);
  const signer = await createKeyPairSignerFromBytes(wallets.svm.secret);
  const rpcUrl = process.env.X402_RPC_URL;
  return new ExactSvmScheme(signer, rpcUrl === undefined || rpcUrl === "" ? undefined : { rpcUrl });
}