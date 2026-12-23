<p align="center">
  <img src="https://raw.githubusercontent.com/magery-ai/x402-buy-and-sell-skills/main/assets/logo.jpg" width="160" alt="x402 logo — 402 with a payment arrow through the zero">
</p>

<h1 align="center">x402-buy-and-sell-skills</h1>

<p align="center">
  <strong>Let your AI agent pay for APIs — and sell its own. Under spend limits you set.</strong>
</p>

<p align="center">
  <a href="https://github.com/magery-ai/x402-buy-and-sell-skills/releases/latest"><img src="https://img.shields.io/github/v/release/magery-ai/x402-buy-and-sell-skills?style=flat-square&color=1d5bb0&label=release" alt="Latest release"></a>
  <a href="https://github.com/magery-ai/x402-buy-and-sell-skills/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-1d5bb0?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/magery-ai/x402-buy-and-sell-skills/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/magery-ai/x402-buy-and-sell-skills/ci.yml?branch=main&style=flat-square&label=tests" alt="Tests"></a>
  <a href="https://agentskills.io"><img src="https://img.shields.io/badge/format-Agent%20Skills-1d5bb0?style=flat-square" alt="Agent Skills format"></a>
  <a href="https://www.npmjs.com/package/@magery-ai/x402-buy-and-sell-skills"><img src="https://img.shields.io/npm/v/@magery-ai/x402-buy-and-sell-skills?style=flat-square&color=1d5bb0&label=npm" alt="npm"></a>
  <a href="#supported-networks"><img src="https://img.shields.io/badge/v0.2-mainnet%20%2B%20testnet-1d5bb0?style=flat-square" alt="Mainnet and testnet"></a>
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
  <img src="https://raw.githubusercontent.com/magery-ai/x402-buy-and-sell-skills/main/assets/social-card.jpg" width="880" alt="x402-buy-and-sell-skills — let your AI agent pay for APIs and sell its own, under spend limits you set">
</p>

x402 is an open standard: a server replies "402 Payment Required" with a price, the client pays per request on-chain, and gets the response — no API keys, no subscriptions. These skills let your agent do both sides:

- **x402-buy** — a local wallet your agent can spend from, but only inside your policy.
- **x402-sell** — put a price on any URL or script with one command, and get paid in USDC.

No cloud wallet. No custody. No build step — the code you read is the code that runs.

Looking for a plain wallet for your agent, without an x402 endpoint in the loop? See [agent-pocket-money](https://github.com/magery-ai/agent-pocket-money): same idea, general purpose sends. Paying through that wallet is next on our list, so today these skills keep their own `~/.x402` wallet.

## Demo

<img src="https://raw.githubusercontent.com/magery-ai/x402-buy-and-sell-skills/main/assets/demo-buy.gif" width="674" alt="Buying one API call for one cent on Base mainnet with a typed approval">

One city, one cent, one typed approval — real Base mainnet. [BaseScan tx](https://basescan.org/tx/0xcd9202f6a549932e670e88a3d1cc47579aeb362ea762858ea04494aeee081724)

<img src="https://raw.githubusercontent.com/magery-ai/x402-buy-and-sell-skills/main/assets/demo-sell.gif" width="674" alt="Selling an API through PayAI's free tier with no account and no API key">

Paywall an API with no account and no API key — PayAI free tier. [BaseScan tx](https://basescan.org/tx/0x26314daa2420d4c4fc47362eadaeecc594d852720a6c12b213b74132777f072f)

## Quick start

Requires Node ≥ 22.18. v0.2 defaults to **mainnet** (Base) and keeps testnet as a
first-class sandbox: pass `--testnet` for the free path. Use a small funded
wallet on mainnet.

```sh
npm install -g @magery-ai/x402-buy-and-sell-skills
x402-install --agent claude        # or openclaw / codex
x402-buy init                      # wallet + two CLOSED profiles (mainnet, testnet)
```

`init` prints your wallet address — fund it with a little USDC on Base for real
payments, or use free Base Sepolia / Solana Devnet USDC from the
[Circle faucet](https://faucet.circle.com/) with `--testnet`. Each profile has
its own policy, ledger and cache:

- `~/.x402/mainnet/policy.json`
- `~/.x402/testnet/policy.json`

Profiles are separate state boundaries: `init --profile testnet --force` rewrites
the testnet policy (after copying the old file to
`policy.json.bak-<timestamp>`) and leaves an existing mainnet policy untouched,
so a testnet re-init never resets a mainnet budget. The wallet keys are shared,
and `--force` still replaces them — the old set goes to `keys.backup-*`, so the
old address stays recoverable. Confirm the new address before funding it.

Both start closed (zero caps, empty allowlist) and read-only (`0444`), so the
edit ritual is `chmod 0644` → edit → `chmod 0444`. A mainnet policy also starts
with `confirmAbove: 0`, which means every payment needs a typed approval. Set
your limits in the profile you intend to spend from:

```json
{
  "maxPerRequest": "0.05",
  "dailyBudget": "0.50",
  "dailyCount": 20,
  "confirmAbove": "0.02",
  "allow": [
    { "host": "x402.org", "network": "base", "payTo": "0x209693Bc6afc0C5328bA36FaF03C514EF312287C" }
  ]
}
```

On mainnet, every `allow` entry must name its `network` (`base` or `solana`);
on testnet the field is optional and an entry without it may match either
testnet network.

Now pay a real x402 endpoint. The official testnet demo is $0.01 per call:

```sh
x402-buy pay --testnet https://x402.org/protected
```

Or pay a mainnet endpoint with the mainnet profile (the default):

```sh
x402-buy pay https://example.com/paid
```

The agent gets the paid content, you get a receipt in the profile's ledger.
That's the whole loop: 402 → policy check → pay → data. Exit codes, typed
approval and `resolve` for unknown outcomes are below, and in the
[x402-buy skill](https://github.com/magery-ai/x402-buy-and-sell-skills/blob/main/skills/x402-buy/SKILL.md).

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
x402-buy resolve <requestId> settled    # or: failed; add --testnet for the testnet profile
```
</details>

`--testnet` selects the testnet profile for `pay`, `receipts` and `resolve`;
without it they read and write `~/.x402/mainnet`. `status` prints both
profiles. The two profiles never share budget or ledger. If a v0.1
`~/.x402/policy.json`, `ledger.jsonl` or `cache/` is still present, every
command refuses with exit `5` and names the paths — move them into `testnet/`,
then run `x402-buy init` to add the closed mainnet profile, or delete them and
re-init.

## Safety model

**Small wallet + closed policy per profile + code-checked payments + typed human approval.**

We assume the agent itself can be prompt-injected. Safety is not a prompt instruction; it is code + a small balance:

1. **Small balance.** Keep only a little USDC in the hot wallet. Worst case is bounded by what's there — on mainnet that is real money.
2. **Closed by default.** `init` writes a policy for each profile that spends nothing, and the mainnet one also starts with `confirmAbove: 0`. No command raises a cap or adds an allowlist entry — only you edit the file.
3. **Deterministic guard.** Every payment is checked twice in code — before signing and on the exact terms being signed — so a seller can't swap price or payee between quote and signature.
4. **Human approval.** Above your threshold, a human types the amount (not "y"). No TTY = no payment. Honest limit: a shell-capable agent can fake a TTY — that's why the balance stays small.
5. **Double-pay protection.** Retries replay the receipt; an unresolved payment blocks until you resolve it by hand.

Honest limits: a same-user shell agent can read the key, chmod the policy, or fake a terminal. The policy file is deterrence, not a boundary. Full threat model: [docs/security.md](https://github.com/magery-ai/x402-buy-and-sell-skills/blob/main/docs/security.md).

## Sell your own API

Selling is optional — most users only buy. When you want to monetize an endpoint:

```sh
# Mainnet: real USDC, settled through Coinbase CDP (default) or PayAI.
x402-sell wrap --target-url http://127.0.0.1:8000 --price 0.001 \
  --pay-to 0xYourWalletAddress --network base --accept-real-money
                                   # writes ./paid-api (byte-identical to the templates in this repo)
cd paid-api && npm install && npm start   # paid endpoint on :3000 (PORT to change), free GET /healthz
```

On a mainnet network, `wrap` prints the network, price, `payTo` and target and
asks you to **type the price** before it writes anything. `--accept-real-money`
is the non-interactive path; it is accepted only with explicit `--price` and
`--pay-to`. Without a TTY and without the flag, a mainnet wrap exits `3` and
writes nothing. Testnet wraps (`--network base-sepolia` or `solana-devnet`)
need no consent and use the free x402.org facilitator; mainnet uses Coinbase
CDP by default.

### Facilitators

The facilitator verifies each payment and submits settlement, and it pays the
gas. Buyers need no facilitator credentials.

- **Testnet:** x402.org, free, with no account and no keys.
- **Mainnet:** start with PayAI. The free tier is 1,000 free credits with
  no signup and no API key; after that `$1` buys 1,000 credits (per-network
  rates; testnets always stay free). A key, when you want one, comes from
  [merchant.payai.network](https://merchant.payai.network).
- **CDP alternative:** 1,000 transactions/month free, but it requires a
  Coinbase account and API key.

Sellers select the provider by URL: set
`X402_FACILITATOR_URL=https://facilitator.payai.network` for PayAI, or leave it
unset for CDP on mainnet and x402.org on testnet. Credentials, when used, live
in `~/.x402/facilitator.json` (mode `0600`, `{apiKeyId, apiKeySecret}`) or the
path in `X402_FACILITATOR_CREDENTIALS` — never in the project. PayAI without
that file runs anonymously; a file that is present but invalid fails loudly.
Docs: [PayAI pricing](https://docs.payai.network/x402/facilitators/pricing),
[authentication](https://docs.payai.network/x402/facilitators/authentication).

`wrap` writes a self-contained `paid-api/` folder. Its whole configuration is one file, `x402.sell.json`:

```json
{
  "price": "0.001",
  "payTo": "0xYourWalletAddress",
  "network": "base",
  "description": "Random joke, one per call",
  "target": { "type": "url", "url": "http://127.0.0.1:8000" }
}
```

`target` can also be a command instead of a URL — `{ "type": "cmd", "argv": ["python3", "joke.py"] }` — so any script becomes a paid API. A typo in the config is an error, never a silent default.

You can test the full cycle for free on testnet: wrap with `--network base-sepolia`, allow `127.0.0.1:3000` in the testnet policy and buy from yourself — the loopback exception makes localhost work without any public hosting. For a Solana mainnet `payTo`, the owner's USDC associated token account must exist; `wrap` checks it and tells you the address if it is missing.

## Supported networks

All four networks use USDC and the `exact` scheme of x402 v2. The wallet key
pair is shared; policy, ledger, cache and lock are per profile.

| Profile | Network | CAIP-2 | USDC |
|---|---|---|---|
| mainnet (default) | Base mainnet | `eip155:8453` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| mainnet | Solana mainnet | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| testnet (`--testnet`) | Base Sepolia | `eip155:84532` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| testnet | Solana Devnet | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

Buyers never pay gas: the facilitator submits settlement. Testnet uses the
free x402.org facilitator. Mainnet defaults to Coinbase CDP; PayAI is
recommended to start because its free tier needs no account or key (see
[Facilitators](#facilitators)). `X402_RPC_URL` overrides the Solana RPC for
transport only — the network, the USDC asset and the signed domain always come
from this table.

## Integrations & standards

**Agent Skills format** ([agentskills.io](https://agentskills.io)) — the skills are plain SKILL.md + scripts, no agent-specific magic.

| Agent | Install |
|---|---|
| Claude Code | `x402-install --agent claude` |
| OpenClaw | `x402-install --agent openclaw` |
| Codex | `x402-install --agent codex` |
| Any SKILL.md-compatible agent | copy `skills/x402-buy` and `skills/x402-sell` into its skills directory |
| ClawHub | `clawhub install @magery-ai/x402-buy` or `clawhub install @magery-ai/x402-sell` |

**Standards supported:** [x402 v2](https://x402.org) (client + seller, `exact` scheme) · [Agent Skills](https://agentskills.io) · MCP (the seller exposes a paid `fetch_target` tool over stdio).

**Skill catalogs:** on ClawHub — `clawhub install @magery-ai/x402-buy` ([card](https://clawhub.ai/magery-ai/skills/x402-buy)) and `clawhub install @magery-ai/x402-sell` ([card](https://clawhub.ai/magery-ai/skills/x402-sell)).

## How it stays auditable

- Plain ESM JavaScript + JSDoc, `tsc --checkJs --noEmit`. No transpile, no minify.
- Every source file ≤150 lines (CI-enforced); exact dependency pins; no install-time scripts.
- Generated seller code is byte-identical to the templates in this repo (sha256 gate).
- Adversarial test suite: price/payee swap, SSRF paths, double-pay, policy tampering, header/env leaks.

## What it is not

Not a custodial wallet, not a facilitator. It's the client + seller glue around the x402 standard, with spend controls. Mainnet is real money: keep the balance small and the caps tight.

## License

[MIT](https://github.com/magery-ai/x402-buy-and-sell-skills/blob/main/LICENSE)

## Star history

<a href="https://star-history.com/#magery-ai/x402-buy-and-sell-skills&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=magery-ai/x402-buy-and-sell-skills&type=Date&theme=dark">
    <img src="https://api.star-history.com/svg?repos=magery-ai/x402-buy-and-sell-skills&type=Date" width="600" alt="Star history chart">
  </picture>
</a>
