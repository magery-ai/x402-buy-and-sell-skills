---
name: x402-buy
description: Pay an x402 (HTTP 402) API from a local USDC wallet under a code-enforced spend policy, and return the response body.
---

# x402-buy

Use this skill when the user asks you to call an API that answers `402 Payment
Required`, or asks you to buy a resource with USDC on **Base Sepolia** or
**Solana Devnet**. The command prints the purchased body on stdout and
diagnostics on stderr.

Do not use it for mainnet, USDT, native ETH/SOL, or as an MCP client. v0.1 is
testnet-only and supports the `exact` scheme with USDC.

## First run

```sh
x402-buy init
```

This creates `~/.x402/` with a wallet key and a **closed** policy: every cap
is zero and no host is allowed. The command prints the wallet address and the
policy path. Fund the address only after the user has opened the policy.

`init --networks base-sepolia,solana-devnet` also creates the Solana key;
`--import` reads an existing key from stdin or `--key-file`, never argv.

## Never edit the policy yourself

The policy is `~/.x402/policy.json`: five keys (`maxPerRequest`,
`dailyBudget`, `dailyCount`, `confirmAbove`, `allow`).
**Never edit `~/.x402/policy.json` yourself — ask the user to do it.** The file is mode
`0444` as deterrence, not a boundary: a shell-capable agent can change it.
The real limits are the small wallet balance and code that refuses to spend.
See `{baseDir}/references/security.md`.

## Commands

```sh
x402-buy status
x402-buy pay <url> [--method GET] [--data -] [--header 'k: v']... [--idempotency-key k]
x402-buy receipts [--limit 20]
x402-buy resolve <requestId> <settled|failed>
```

- `pay` probes first. A response that is not `402` is printed and costs
  nothing. A `402` is paid only if the host, USDC asset, network, scheme,
  price and (optional) `payTo` pin all pass the policy.
- `--data -` reads the request body from stdin.
- A replay within 120 seconds, or a matching `--idempotency-key`, prints the
  cached body and sends nothing.
- `receipts` is the audit trail: `settled`, `unknown`, `denied`, `aborted`,
  `resolved-settled`, `resolved-failed`.
- `resolve` is only for an `unknown` outcome. It is a human decision; never
  guess `settled` or `failed` for the user.

## Exit codes

| Code | Meaning | What to do |
|---|---|---|
| `0` | success (or a non-402 response) | use stdout |
| `2` | policy denied | do not retry a rewritten URL; tell the user which rule failed |
| `3` | approval required but no TTY, or the typed amount did not match | ask the human to run it in a real terminal; do not allocate a pty or answer the prompt |
| `4` | payment outcome **unknown** | money may have moved; do **not** retry; give the user the requestId and ask them to run `x402-buy resolve <requestId> settled\|failed` |
| `5` | local or pre-payment failure; nothing was signed | fix the cause and retry. This includes `another x402-buy is running` (the lock is busy) and probe failures (`nothing was signed`) |
| `6` | paid, but the remote response failed | the ledger row is `settled`; show the error/body; a retry pays again |

## Approval

If the amount is above `confirmAbove`, the human must **type the amount** at
the prompt, not `y`. A non-interactive run is denied with exit `3` and
nothing is signed. Do not try to satisfy the prompt programmatically.

## References

- `{baseDir}/references/networks.md` — the two testnet networks, USDC
  addresses and the facilitator.
- `{baseDir}/references/security.md` — what the policy, lock, TTY prompt and
  key files do and do not protect.