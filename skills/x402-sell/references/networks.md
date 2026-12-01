# Networks for sellers

v0.2 supports **mainnet** (default for `--network base` or `--network solana`)
and **testnet** (`base-sepolia`, `solana-devnet`). One price, one `payTo`, one
network per config.

| Name | CAIP-2 | USDC | Facilitator |
|---|---|---|---|
| Base | `eip155:8453` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | Coinbase CDP (default) or PayAI |
| Solana | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | Coinbase CDP (default) or PayAI |
| Base Sepolia | `eip155:84532` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | `https://x402.org/facilitator` |
| Solana Devnet | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` | `https://x402.org/facilitator` |

The buyer does not pay gas; the facilitator submits settlement. Testnet needs
no credentials. Mainnet defaults to Coinbase CDP and reads `apiKeyId` and
`apiKeySecret` from `~/.x402/facilitator.json` (mode `0600`), or from the path
in `X402_FACILITATOR_CREDENTIALS`. Never put that file in the project. Set
`X402_FACILITATOR_URL=https://facilitator.payai.network` to settle through
PayAI; the same file works because the URL, not the file shape, picks the
provider. A mainnet network pointed at x402.org is refused: that facilitator
settles testnets only.

## payTo rules

- **Base or Base Sepolia:** a valid EIP-55 address. A bad mixed-case checksum
  is rejected, not normalized.
- **Solana or Solana Devnet:** a base58 **owner** public key, not a token
  account. The server derives the owner's USDC associated token account for
  that network's mint and checks it is created (`getAccountInfo`, read-only).
  If it is missing, create it for about 0.002 SOL and rerun; an owner without
  an ATA cannot receive USDC.

Both checks run during `wrap` and again at server/MCP startup, before a port
or transport is bound.

## RPC is transport only

`X402_RPC_URL` overrides the Solana RPC for transport. It never changes the
CAIP-2 network, the USDC mint, the price or the signed domain: those come from
this table and from the generated config. An untrusted RPC can lie about
account state, but it cannot redirect a payment to another asset or chain.

## Price and real money

`price` is a decimal USDC string with at most six decimals and greater than
zero. It is the only advertised amount: no surcharges, no per-request fee
added by the server. `description`, if present, is one line of plain text in
the `402` body.

Testnet assets have no value. Mainnet USDC is real: keep the price deliberate,
expect CDP settlement to be pending sometimes, and never accept another token.
A mainnet wrap requires a typed price or `--accept-real-money`; see the skill.