<p align="center">
  <img src="assets/logo.jpg" width="160" alt="x402 logo — 402 with a payment arrow through the zero">
</p>

<h1 align="center">x402-buy-and-sell-skills</h1>

<p align="center">
  <strong>Let your AI agent pay for APIs — and sell its own. Under spend limits you set.</strong>
</p>

<p align="center">
  <a href="https://github.com/magery-ai/x402-buy-and-sell-skills/releases/latest"><img src="https://img.shields.io/github/v/release/magery-ai/x402-buy-and-sell-skills?style=flat-square&color=1d5bb0&label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1d5bb0?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/magery-ai/x402-buy-and-sell-skills/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/magery-ai/x402-buy-and-sell-skills/ci.yml?branch=main&style=flat-square&label=tests" alt="Tests"></a>
  <a href="https://agentskills.io"><img src="https://img.shields.io/badge/format-Agent%20Skills-1d5bb0?style=flat-square" alt="Agent Skills format"></a>
  <a href="https://www.npmjs.com/package/@magery-ai/x402-buy-and-sell-skills"><img src="https://img.shields.io/npm/v/@magery-ai/x402-buy-and-sell-skills?style=flat-square&color=1d5bb0&label=npm" alt="npm"></a>
  <a href="#supported-networks"><img src="https://img.shields.io/badge/v0.1-testnet%20only-orange?style=flat-square" alt="Testnet only"></a>
  <a href="https://github.com/magery-ai/x402-buy-and-sell-skills/stargazers"><img src="https://img.shields.io/github/stars/magery-ai/x402-buy-and-sell-skills?style=flat-square&color=1d5bb0&label=stars" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#safety-model">Safety</a> ·
  <a href="#sell-your-own-api">Sell</a> ·
  <a href="#supported-networks">Networks</a> ·
  <a href="#integrations--standards">Integrations</a> ·
  <a href="#star-history">Stars</a>
</p>

<p align="center">
  <img src="assets/social-card.jpg" width="880" alt="x402-buy-and-sell-skills — let your AI agent pay for APIs and sell its own, under spend limits you set">
</p>

<p align="center">
  <img src="assets/demo.gif" width="880" alt="Real testnet run: x402-buy status, policy.json, a $0.01 payment to x402.org/protected, and the settled receipts">
</p>

x402 is an open standard: a server replies "402 Payment Required" with a price, the client pays per request on-chain, and gets the response — no API keys, no subscriptions. These skills let your agent do both sides:

- **x402-buy** — a local wallet your agent can spend from, but only inside your policy.
- **x402-sell** — put a price on any URL or script with one command. (Real payouts arrive with mainnet in 0.2.)

No cloud wallet. No custody. No build step — the code you read is the code that runs.

## Quick start

Requires Node ≥ 22.18. v0.1 is testnet-only — no real money moves. Get free testnet USDC from the [Circle faucet](https://faucet.circle.com/).

```sh
npm install -g @magery-ai/x402-buy-and-sell-skills
x402-install --agent claude        # or openclaw / codex
x402-buy init                      # creates a wallet + a CLOSED policy
```

`init` prints your wallet address — fund it with a little Base Sepolia USDC from the faucet. The policy starts closed (zero caps, empty allowlist) and is read-only (`0444`), so the edit ritual is `chmod 0644` → edit → `chmod 0444`. Set your limits:

```json
{
  "maxPerRequest": "0.05",
  "dailyBudget": "0.50",
  "dailyCount": 20,
  "confirmAbove": "0.02",
  "allow": [
    { "host": "x402.org", "payTo": "0x209693Bc6afc0C5328bA36FaF03C514EF312287C" }
  ]
}
```

Now pay a real x402 endpoint — the official testnet demo, $0.01 per call:

```sh
x402-buy pay https://x402.org/protected
```

The agent gets the paid content, you get a receipt in the local ledger. That's the whole loop: 402 → policy check → pay → data. Exit codes, typed approval and `resolve` for unknown outcomes are below, and in the [x402-buy skill](skills/x402-buy/SKILL.md).

<details>
<summary><strong>Exit codes and unknown outcomes</strong></summary>

| Code | Meaning | What to do |
|---|---|---|
| `0` | success, or a non-402 response | use stdout |
| `2` | policy denied | do not retry a rewritten URL; tell the user which rule failed |
| `3` | approval required but no TTY, or the typed amount did not match | ask the human to run it in a real terminal; do not allocate a pty |
| `4` | payment outcome unknown | money may have moved; do **not** retry; give the user the requestId |
| `5` | local or pre-payment failure; nothing was signed | fix the cause and retry (includes `another x402-buy is running`) |
| `6` | paid, but the remote response failed | the ledger row is `settled`; show the error; a retry pays again |

An `unknown` outcome never expires and reserves budget. Only a human clears it:

```sh
x402-buy resolve <requestId> settled    # or: failed
```
</details>

## Safety model

**Small wallet + closed policy + code-checked payments + typed human approval.**

We assume the agent itself can be prompt-injected. Safety is not a prompt instruction; it is code + a small balance:

1. **Small balance.** Keep only a little testnet USDC in the hot wallet. Worst case is bounded by what's there.
2. **Closed by default.** `init` writes a policy that spends nothing. No command raises a cap or adds an allowlist entry — only you edit the file.
3. **Deterministic guard.** Every payment is checked twice in code — before signing and on the exact terms being signed — so a seller can't swap price or payee between quote and signature.
4. **Human approval.** Above your threshold, a human types the amount (not "y"). No TTY = no payment. Honest limit: a shell-capable agent can fake a TTY — that's why the balance stays small.
5. **Double-pay protection.** Retries replay the receipt; an unresolved payment blocks until you resolve it by hand.

Honest limits: a same-user shell agent can read the key, chmod the policy, or fake a terminal. The policy file is deterrence, not a boundary. Full threat model: [docs/security.md](docs/security.md).

## Sell your own API

Selling is optional — most users only buy. When you want to monetize an endpoint:

```sh
x402-sell wrap --target-url http://127.0.0.1:8000 --price 0.001 --pay-to 0xYourWalletAddress --network base-sepolia
                                   # writes ./paid-api (byte-identical to the audited templates)
cd paid-api && npm install && npm start   # paid endpoint on :3000 (PORT to change), free GET /healthz
```

`wrap` writes a self-contained `paid-api/` folder. Its whole configuration is one file, `x402.sell.json`:

```json
{
  "price": "0.001",
  "payTo": "0xYourWalletAddress",
  "network": "base-sepolia",
  "description": "Random joke, one per call",
  "target": { "type": "url", "url": "http://127.0.0.1:8000" }
}
```

`target` can also be a command instead of a URL — `{ "type": "cmd", "argv": ["python3", "joke.py"] }` — so any script becomes a paid API. A typo in the config is an error, never a silent default.

You can test the full cycle on your own machine: allow `127.0.0.1:3000` in your policy and buy from yourself — the loopback exception makes localhost work without any public hosting. Real payouts arrive with mainnet in 0.2.

## Supported networks

| Network | Status | Asset |
|---|---|---|
| Base Sepolia | ✅ v0.1 | USDC (testnet, free from faucet) |
| Solana Devnet | ✅ v0.1 | USDC (testnet, free from faucet) |
| Base mainnet | planned 0.2 | USDC |
| Solana mainnet | planned 0.2 | USDC |

Payments use the `exact` scheme of the x402 v2 protocol; settlement goes through the x402.org facilitator.

## Integrations & standards

**Agent Skills format** ([agentskills.io](https://agentskills.io)) — the skills are plain SKILL.md + scripts, no agent-specific magic.

| Agent | Install |
|---|---|
| Claude Code | `x402-install --agent claude` |
| OpenClaw | `x402-install --agent openclaw` |
| Codex | `x402-install --agent codex` |
| Any SKILL.md-compatible agent | copy `skills/x402-buy` and `skills/x402-sell` into its skills directory |

**Standards supported:** [x402 v2](https://x402.org) (client + seller, `exact` scheme) · [Agent Skills](https://agentskills.io) · MCP (the seller exposes a paid `fetch_target` tool over stdio).

**Catalog listings:** coming soon — links will appear here as the skills get published to skill catalogs and marketplaces.

## How it stays auditable

- Plain ESM JavaScript + JSDoc, `tsc --checkJs --noEmit`. No transpile, no minify.
- Every source file ≤150 lines (CI-enforced); exact dependency pins; no install-time scripts.
- Generated seller code is byte-identical to the audited templates (sha256 gate).
- Adversarial test suite: price/payee swap, SSRF paths, double-pay, policy tampering, header/env leaks.

## What it is not

Not a custodial wallet, not a facilitator. It's the client + seller glue around the x402 standard, with spend controls. v0.1 is testnet-only.

## License

[MIT](LICENSE)

## Star history

<a href="https://star-history.com/#magery-ai/x402-buy-and-sell-skills&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=magery-ai/x402-buy-and-sell-skills&type=Date&theme=dark">
    <img src="https://api.star-history.com/svg?repos=magery-ai/x402-buy-and-sell-skills&type=Date" width="600" alt="Star history chart">
  </picture>
</a>
