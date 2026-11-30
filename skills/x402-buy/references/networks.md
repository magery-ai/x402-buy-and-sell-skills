# Networks

v0.1 is **testnet-only**. There is no mainnet path, no USDT and no native
ETH/SOL payment. The `exact` scheme moves USDC; the facilitator submits the
settlement, so the buyer does not need gas in the wallet.

| Name | CAIP-2 | USDC |
|---|---|---|
| Base Sepolia | `eip155:84532` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| Solana Devnet | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

Facilitator: `https://x402.org/facilitator`.

## What the buyer checks

The `accepts[]` entry chosen from a `402` must be:

- `scheme: "exact"`;
- a network the wallet was initialized for (`init --networks …`);
- that network's USDC contract/mint, not another token;
- an integer atomic amount within `maxPerRequest`, the daily budget and the
  daily count;
- an allowlisted host and, when the policy entry pins one, the exact `payTo`.

Anything else is a policy denial (exit `2`), not a fallback. Missing fields
are denied too.

## Testnet value

Base Sepolia ETH and Devnet SOL are free from faucets; test USDC has no
market value. Never point this skill at a mainnet endpoint, and never fund the
wallet with assets you cannot afford to lose. The bounded balance is the first
control, not the policy file. See `security.md`.