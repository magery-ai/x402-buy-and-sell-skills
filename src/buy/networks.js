// One table for every network this client can pay on. The CAIP-2, the USDC
// contract and the profile are written down exactly once: selection, the spend
// guard, the signer and the approval prompt all read them from here, so a typo
// cannot make one layer sign a different asset than another.
//
// The RPC override (`X402_RPC_URL`) is transport only and is not part of this
// table: the signed EIP-712 domain and the expected asset always come from the
// constants below, never from an endpoint the user configured.

/** @typedef {"base"|"solana"|"base-sepolia"|"solana-devnet"} NetworkName */
/** @typedef {{ profile: "mainnet"|"testnet", caip2: string, usdc: string, label: string }} NetworkInfo */

/** @type {Record<NetworkName, NetworkInfo>} */
export const NETWORKS = {
  base: {
    profile: "mainnet",
    caip2: "eip155:8453",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    label: "Base mainnet",
  },
  solana: {
    profile: "mainnet",
    caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    label: "Solana mainnet",
  },
  "base-sepolia": {
    profile: "testnet",
    caip2: "eip155:84532",
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    label: "Base Sepolia",
  },
  "solana-devnet": {
    profile: "testnet",
    caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    label: "Solana devnet",
  },
};

export const NETWORK_NAMES = /** @type {NetworkName[]} */ (Object.keys(NETWORKS));

/**
 * @param {string} caip2
 * @returns {NetworkName | undefined}
 */
export function networkName(caip2) {
  return NETWORK_NAMES.find((n) => NETWORKS[n].caip2 === caip2);
}

/** @param {NetworkName} name @returns {"mainnet"|"testnet"} */
export function profileOfNetwork(name) {
  return NETWORKS[name].profile;
}

/** @param {NetworkName} name @returns {"evm"|"svm"} */
export function familyOf(name) {
  return NETWORKS[name].caip2.startsWith("eip155:") ? "evm" : "svm";
}

/**
 * `"Base mainnet (eip155:8453)"`, or the raw string if it is not in the table.
 * @param {string} caip2
 * @returns {string}
 */
export function labelOf(caip2) {
  const name = networkName(caip2);
  return name === undefined ? caip2 : `${NETWORKS[name].label} (${caip2})`;
}

/**
 * The denial reason when a 402 offers the other profile's chain. The command
 * picked the profile; the seller may only narrow within it.
 * @param {NetworkName} name
 * @param {"mainnet"|"testnet"} profile
 * @returns {string}
 */
export function profileMismatch(name, profile) {
  const other = profileOfNetwork(name);
  const hint = profile === "mainnet" ? "use --testnet" : "drop --testnet";
  return `${labelOf(NETWORKS[name].caip2)} is a ${other} network, outside the ${profile} profile (${hint})`;
}