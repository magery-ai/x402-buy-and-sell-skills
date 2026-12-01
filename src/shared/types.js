// Shared JSDoc types. This file has no runtime code on purpose: a typedef
// declared in a module with real exports is importable as import("./x.js").T,
// so putting every shared shape in one place keeps the definitions from
// drifting between modules.

/** Micro-USDC: an integer count of 1/1_000_000 USDC. Always bigint, never Number. @typedef {bigint} Micro */

/** One allowlist entry: an exact host, optionally pinning the payment address. Mainnet entries also pin the network. @typedef {{ host: string, payTo?: string, network?: "base"|"solana"|"base-sepolia"|"solana-devnet" }} AllowEntry */

/**
 * The five-key policy file. Amounts are already parsed to
 * Micro; `allow` is empty in the closed default.
 * @typedef {{
 *   maxPerRequest: Micro,
 *   dailyBudget: Micro,
 *   dailyCount: number,
 *   confirmAbove: Micro,
 *   allow: AllowEntry[]
 * }} Policy
 */

/**
 * Ledger statuses. Only `resolved-*` resolves an `unknown`, and
 * only `resolve` writes them; `denied` and `aborted` are terminal facts about
 * attempts that never became reservations.
 * @typedef {"settled"|"unknown"|"denied"|"aborted"|"resolved-settled"|"resolved-failed"} Status
 */

/**
 * One ledger line. Amounts are decimal strings (the file is JSON and bigint
 * does not serialize); `validBefore` exists only on rows that reached a
 * signature.
 * @typedef {{
 *   ts: string,
 *   host: string,
 *   url: string,
 *   path: string,
 *   method: string,
 *   bodyHash: string,
 *   amount: string,
 *   asset: string,
 *   network: string,
 *   payTo: string,
 *   status: Status,
 *   tx?: string,
 *   validBefore?: string,
 *   requestId: string,
 *   idempotencyKey?: string
 * }} LedgerRow
 */

/**
 * What an idempotency key is scoped to. `host` must already be normalized by
 * the same function the allowlist uses.
 * @typedef {{ host: string, method: string, path: string, bodyHash: string, key: string }} IdempotencyScope
 */

export {};