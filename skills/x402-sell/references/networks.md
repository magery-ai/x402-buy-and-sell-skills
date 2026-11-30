# Networks for sellers

v0.1 is **testnet-only**. One price, one `payTo`, one network per config.

| Name | CAIP-2 | USDC |
|---|---|---|
| Base Sepolia | `eip155:84532` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| Solana Devnet | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

Facilitator: `https://x402.org/facilitator`. The buyer does not pay gas; the
protocol settles USDC.

## payTo rules

- **Base Sepolia:** a valid EIP-55 address. A bad mixed-case checksum is
  rejected, not normalized.
- **Solana Devnet:** a base58 **owner** public key, not a token account. The
  server derives the owner's USDC associated token account and checks it is
  created (`getAccountInfo`, read-only). If it is missing, create it for about
  0.002 SOL and rerun; an owner without an ATA cannot receive USDC.

Both checks run during `wrap` and again at server/MCP startup, before a port
or transport is bound.

## Price

`price` is a decimal USDC string with at most six decimals and greater than
zero. It is the only advertised amount: no surcharges, no per-request fee
added by the server. `description`, if present, is one line of plain text in
the `402` body.

Testnet assets have no value. Never point a generated project at mainnet or
accept another token.