---
name: x402-sell
description: Put an existing HTTP API or local command behind an x402 USDC paywall, as a one-command Express server and an MCP tool.
---

# x402-sell

Use this skill when the user wants to **charge for** an API or command they
already have: a paid HTTP endpoint, a paid MCP tool, or both. The seller keeps
the upstream; `x402-sell` handles the `402`, verification and settlement.

Do not use it for mainnet, USDT, native ETH/SOL, or an endpoint that must be
free. v0.1 is testnet-only (**Base Sepolia** or **Solana Devnet**), USDC only,
scheme `exact`.

## Wrap a target

Exactly one target is required:

```sh
# An existing HTTP service:
x402-sell wrap --target-url http://127.0.0.1:8000 \
  --price 0.001 --pay-to 0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed \
  --network base-sepolia --out paid-api

# A local command; the argument is a JSON array, never a shell string:
x402-sell wrap --target-cmd '["python3","app.py"]' \
  --price 0.001 --pay-to 0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed \
  --network base-sepolia --out paid-api
```

Options:

- `--price` — USDC amount, at most six decimals, greater than zero.
- `--pay-to` — checksummed EVM address, or a Solana **owner** public key whose
  USDC associated token account already exists.
- `--network` — `base-sepolia` or `solana-devnet`.
- `--description` — optional one-line text shown in the `402`.
- `--allow-public-target` — only when the human has explicitly agreed to
  proxy a non-loopback URL. Without it, a public target is refused.

`wrap` validates everything before it writes anything. It never edits a
non-empty `--out`. The generated project is plain ESM copying the audited
templates, plus `x402.sell.json`.

## Run it

```sh
cd paid-api
npm install
npm start                 # same as: x402-sell run --config x402.sell.json
npm run mcp               # same as: x402-sell mcp --config x402.sell.json
```

`x402.sell.json` is the only config and has five keys: `price`, `payTo`,
`network`, `description` (optional), `target`. A typo is an error, never a
default. Do not read price or `payTo` from the command line at run time: the
config file is the source.

- `run` serves one paid catch-all at the configured price and `GET /healthz`
  free. Settlement appends to `sales.jsonl` in the working directory.
- `mcp` serves the same target as one stdio MCP tool, `fetch_target`. The
  caller pays inside the tool call; the handler calls the target once and
  never loops through the local HTTP endpoint.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | wrap succeeded, or the server shut down cleanly |
| `1` | startup failure (port in use, missing Solana ATA, or the MCP facilitator cannot be reached at startup) |
| `5` | invalid config or arguments; nothing was written or bound |

Allowed actions are refused with `5`; they are never guessed.

## What to tell the user

- One advertised price, no surcharges. The server does not add fees.
- The upstream command runs as the seller's user. The child environment is
  only `PATH`, `HOME`, `LANG`, `TZ`; request data never reaches argv or env.
  Payment proofs and caller provenance headers are stripped before the
  upstream. This is an injection boundary, not a sandbox.
- The Solana `payTo` is an owner key, not a token account. If its USDC ATA is
  missing, create it for about 0.002 SOL; the check fails at startup.
- Keep the seller key and the config out of the served project's public
  files. Testnet only.

## References

- `{baseDir}/references/networks.md` — testnet networks, USDC addresses and
  `payTo` rules.
- `{baseDir}/references/mcp-guide.md` — the MCP tool, its input and the
  client payment flow.