# Security Policy

## Supported versions

Security fixes land on the latest `0.2.x` release. Upgrade with
`npm install -g @magery-ai/x402-buy-and-sell-skills@latest`. The `0.1.x` line
is unsupported.

## Reporting a vulnerability

Report privately through GitHub Security Advisories:

https://github.com/magery-ai/x402-buy-and-sell-skills/security/advisories/new

Do not open a public issue with reproduction details. If you cannot use the
advisory form, open an issue that asks for a private channel and contains no
vulnerability details.

Please include:

- the affected version (the npm version or `x402-buy --version`),
- the command or configuration that triggers it,
- what an attacker gains — spend, key exposure, forged settlement, SSRF, a
  policy bypass,
- a minimal reproduction if you have one.

We aim to acknowledge within five business days and to agree a disclosure date
with you. This is a small project: that is a best-effort target, not an SLA.

## Scope

In scope: this package's code (`bin/`, `src/`, `skills/`), the project that
`x402-sell wrap` generates, and the policy and ledger boundary. The buyer's hot
wallet is deliberately small, so a loss bounded by the policy cap and the
wallet balance is the designed worst case, not a vulnerability.

Out of scope: defects in the pinned upstream SDKs and facilitators (report
those upstream), and a same-user shell process that can read the wallet key or
rewrite the policy file. The full boundary is in the threat model:

https://github.com/magery-ai/x402-buy-and-sell-skills/blob/main/docs/security.md

## Safe harbor

We will not pursue legal action for good-faith research that stays within the
scope above, avoids privacy violations and service disruption, and gives us
reasonable time to fix before disclosure. Test on testnet or with your own
wallet; do not touch other users' funds.