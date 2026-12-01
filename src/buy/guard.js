// Deterministic spend policy and the one approval prompt.
// This is the only function that decides whether money may move: shape, money,
// then approval. It is called twice per pay — once before the SDK is allowed to
// sign, and once on the exact requirements it is about to sign — and it derives
// every answer from its arguments, so the preflight call can never be reused as
// consent for a different response. The seller controls every field below, so
// missing counts as denied, never as "use the default".

import { formatUsdc } from "../shared/amount.js";
import { selectAllowEntry } from "../shared/hosts.js";
import { PolicyError } from "../shared/policy.js";
import { dayTotals } from "../shared/ledger.js";
import { NETWORKS, networkName, profileMismatch, profileOfNetwork } from "./networks.js";
import { microOf } from "./pay-offer.js";

/** @typedef {import("../shared/types.js").Policy} Policy */
/** @typedef {import("../shared/types.js").LedgerRow} LedgerRow */
/** @typedef {import("../shared/types.js").Micro} Micro */

/** A policy said no before anything was signed: exit 2. @extends PolicyError */
export class PolicyDenied extends PolicyError {
  /** @param {string} reason @param {string} message */
  constructor(reason, message) {
    super(message);
    this.name = "PolicyDenied";
    this.reason = reason;
  }
}

/** Policy allowed it, the human did not: exit 3, and it is not a denial. */
export class ApprovalDenied extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ApprovalDenied";
  }
}

// `name` and `version` are the EIP-712 domain of the USDC contract, so the EVM
// scheme cannot sign without them; `paymentFlow` is the SDK's routing hint.
// Anything else is a lever we do not understand — `splits` alone can carve
// eight payees out of `amount` while `payTo` still matches the pin.
const SAFE_EXTRA = new Set(["name", "version", "paymentFlow"]);
const MAX_TIMEOUT_SECONDS = 300;

/**
 * @typedef {{
 *   policy: Policy, rows: LedgerRow[], now: Date, url: URL,
 *   profile: "mainnet"|"testnet",
 *   confirm: (amount: Micro) => Promise<boolean>,
 *   surface?: "preflight" | "hook"
 * }} GuardCtx
 */

/**
 * @param {any} requirements the SDK's PaymentRequirements
 * @param {GuardCtx} ctx
 * @returns {Promise<void>}
 */
export async function guard(requirements, ctx) {
  const { policy, rows, now, url } = ctx;

  // Shape. Resolve the network first: the profile invariant and the allow
  // entry both need it. selectAllowEntry throws HostDenied (host, payTo pin,
  // scheme, userinfo), which is already a PolicyError with a reason.
  if (typeof requirements !== "object" || requirements === null) {
    throw new PolicyDenied("offer", "denied: the paid response offers no payment requirements");
  }
  if (typeof requirements.payTo !== "string" || requirements.payTo === "") {
    throw new PolicyDenied("payTo", "denied: the offer has no payTo");
  }
  const name = typeof requirements.network === "string" ? networkName(requirements.network) : undefined;
  if (name === undefined) {
    throw new PolicyDenied("network", `denied: network ${String(requirements.network)} is not one this client pays on`);
  }
  // The command picked the profile; the 402 can only narrow within it. This is
  // the invariant that makes a testnet signature impossible under mainnet.
  if (profileOfNetwork(name) !== ctx.profile) {
    throw new PolicyDenied("network", `denied: ${profileMismatch(name, ctx.profile)}`);
  }
  selectAllowEntry(policy.allow, url, requirements.payTo, name);
  if (requirements.scheme !== "exact") {
    throw new PolicyDenied("scheme", `denied: scheme ${String(requirements.scheme)} is not exact`);
  }
  if (requirements.asset !== NETWORKS[name].usdc) {
    throw new PolicyDenied("asset", `denied: asset ${String(requirements.asset)} is not ${requirements.network}'s USDC`);
  }
  const timeout = requirements.maxTimeoutSeconds;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_SECONDS) {
    throw new PolicyDenied("timeout", `denied: maxTimeoutSeconds ${String(timeout)} is outside 1..${MAX_TIMEOUT_SECONDS}`);
  }
  const extra = requirements.extra ?? {};
  for (const key of Object.keys(extra)) {
    if (!SAFE_EXTRA.has(key)) throw new PolicyDenied("extra", `denied: extra key ${key} is not one this client understands`);
  }

  // Money. An `unknown` reservation holds budget across midnight.
  const amount = microOf(requirements.amount);
  if (amount > policy.maxPerRequest) {
    throw new PolicyDenied("price", `denied: ${formatUsdc(amount)} is above maxPerRequest ${formatUsdc(policy.maxPerRequest)}`);
  }
  const { spent, count } = dayTotals(rows, now);
  if (spent + amount > policy.dailyBudget) {
    throw new PolicyDenied(
      "budget",
      `denied: ${formatUsdc(spent + amount)} would exceed today's budget of ${formatUsdc(policy.dailyBudget)}`,
    );
  }
  if (count + 1 > policy.dailyCount) {
    throw new PolicyDenied("count", `denied: this would be request ${count + 1}, above dailyCount ${policy.dailyCount}`);
  }

  // Approval last, and only at the hook: that is the one moment the SDK
  // guarantees nothing has been signed, so the human is asked exactly once.
  if (ctx.surface === "hook" && amount > policy.confirmAbove) {
    if (!(await ctx.confirm(amount))) throw new ApprovalDenied(`aborted: ${formatUsdc(amount)} needs approval and there was none`);
  }
}

export { ttyConfirm } from "./confirm.js";
