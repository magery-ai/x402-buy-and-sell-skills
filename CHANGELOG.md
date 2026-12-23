# Changelog

All notable changes to `@magery-ai/x402-buy-and-sell-skills`. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project uses semantic versioning.

## 0.2.7

### Added

- **ClawHub metadata for both skills.** `skills/x402-buy` and `skills/x402-sell`
  now carry `agents/openai.yaml` (display name, short description, icon paths)
  and a square `assets/icon.png` cropped from the existing `assets/logo.jpg`, so
  ClawHub shows an icon, a short summary and a display name on both cards.
- **Skill frontmatter:** `license: MIT` and `metadata.openclaw` (emoji and
  homepage) on both SKILL.md files; the sell description names `monetize`.

### Changed

- **README:** the skill catalog section now lists the two ClawHub packages and
  their `clawhub install` commands instead of "coming soon".
- Version 0.2.7; no runtime behaviour change.

## 0.2.6

### Fixed

- **The Base fork test no longer fails on an EIP-7702 delegated address.** Both
  fixed test keys resolve to addresses that carry an EIP-7702 delegation on Base
  mainnet, so the strict verifier took the ERC-1271 path and rejected the plain
  ECDSA signature. The test now clears the delegation inside the fork
  (`anvil_setCode`) before the payment is verified, so the fork presents both
  accounts as plain EOAs. Test-only change; the shipped package is unchanged.

## 0.2.5

### Changed

- **Documented that `--force` rotates the shared wallet keys.** 0.2.4 changed
  only which policy a forced re-init rewrites, but `--force` still replaces the
  wallet keys, which both profiles share. README and the buy skill now say so,
  and name the backup path (`keys.backup-*`) and the need to confirm the new
  address before funding it. Behaviour is unchanged from 0.2.4; this release
  only makes the contract visible where the changelog reader would look.

## 0.2.4

### Fixed

- **`init --force` no longer resets the other profile.** It used to rewrite
  both `policy.json` files, so re-initialising testnet silently erased a
  mainnet budget a human had set. It now rewrites only the selected profile,
  after copying the old policy next to it as `policy.json.bak-<timestamp>`
  (mode `0600`).
- **`forwardUrl` no longer reads an upstream response without a limit.** The
  body is streamed and aborted at 1 MiB (`controller.abort()` plus a
  `ForwardError` 502), matching the existing command-path ceiling
  (`MAX_STDOUT`).

### Added

- `init --profile mainnet|testnet` (default `mainnet`).
- The `mainnet_fork` CI job, with a pinned foundry 1.10.1 + sha256, actually
  runs the Base fork test. Without the `X402_FORK_RPC` secret the job is shown
  as skipped with the reason instead of passing empty; a skip inside the job
  is an error.

### Changed

- `@coinbase/cdp-sdk` 1.62.0 to 1.64.0 (transitive zod/abitype; the three high
  advisories are closed and `npm audit --omit=dev` is clean).
- Docs separate the profile from the chain: `--testnet` selects the profile,
  `--network(s)` selects the chain, and `testnet` is the umbrella for Base
  Sepolia and Solana Devnet.
- npm keywords: +`stablecoin`, +`api-monetization`.

## 0.2.3

### Fixed

- **PayAI no longer requires a credentials file.** PayAI's free tier is 1,000
  credits with no signup and no API key, but the seller demanded
  `~/.x402/facilitator.json` as soon as the PayAI URL was set. With no
  credentials file it now uses the anonymous client; an existing file still
  selects the signed client, and a file that is present but invalid fails
  loudly instead of silently downgrading. CDP still requires credentials.

### Added

- A **Facilitators** section in the seller network reference and the README:
  buyers need no facilitator credentials, testnet is free and keyless, PayAI
  is the keyless mainnet start (1,000 free credits, then `$1` = 1,000
  credits), and CDP is the alternative (1,000 transactions/month, Coinbase
  account and API key).

## 0.2.2

Pre-launch review fixes: public docs, packaging, one ledger edge case.

### Added

- `SECURITY.md`: private vulnerability reporting through GitHub Security
  Advisories, the supported `0.2.x` line, scope, safe harbor, and a link to
  the threat model.

### Changed

- `LICENSE` now carries the full MIT License text (copyright 2026 Magery.ai).
  The bare `MIT` was classified as NOASSERTION by GitHub.
- README images and its docs, skill and license links are absolute GitHub
  URLs, so they render on npmjs.com without shipping `assets/` or `docs/` in
  the tarball.
- The seller templates are described as "the templates in this repo"; no
  independent audit is claimed.
- The stale v0.1 `demo.gif` and `demo.cast` are removed until the mainnet
  demo is re-recorded.
- `ws` is overridden to 8.23.1, so viem's nested copy is deduped to the
  patched release.

### Fixed

- A payment resolved `failed` and then retried at the same URL could never be
  resolved again: the second `unknown` reserved budget forever. A
  `resolved-failed` now releases only the unknowns written before it; a
  `resolved-settled` still closes the request permanently.

## 0.2.1

Solana fixes found by the first real-money runs, plus the PayAI facilitator.

### Added

- PayAI facilitator for mainnet sellers, selected with
  `X402_FACILITATOR_URL=https://facilitator.payai.network`. It authenticates
  with a fresh EdDSA JWT per request and reads the same credentials file; CDP
  stays the default and neither provider is loaded by a testnet seller.

### Fixed

- **Solana payments were refused before signing.** The spend guard allowed only
  the EVM `extra` keys (`name`, `version`, `paymentFlow`), but every SVM offer
  carries `feePayer` and `transactionVersions`, and an RPC-backed seller also
  sends `recentBlockhash` and `lastValidBlockHeight`. Every Solana payment was
  denied as an unknown lever. The safe set is now per chain family, and the SVM
  fields are shape-checked: a 32-byte base58 `feePayer` and `recentBlockhash`,
  `transactionVersions` a non-empty subset of `[0,1]`, and a non-negative
  `lastValidBlockHeight`. `splits` and every other unknown key stay denied, and
  an EVM offer still refuses the SVM keys. Testnet only ever selected EVM, so
  live Solana was the first place this surfaced.
- **Solana sellers advertised no blockhash.** `serverSchemeFor` built
  `ExactSvmScheme` without an RPC URL, so `enhancePaymentRequirements` never
  added `recentBlockhash`/`lastValidBlockHeight` to the 402. A facilitator that
  simulates on its own node cannot see the buyer's blockhash and rejected a
  valid payment with `BlockhashNotFound`. The SVM scheme now gets the network's
  RPC (`X402_RPC_URL` is honoured as the same override the ATA check uses), so
  the 402 carries a fresh blockhash from the RPC family the facilitator uses.

## 0.2.0

Mainnet support for both skills: Base and Solana mainnet, USDC, the `exact`
scheme, with testnet kept as a first-class sandbox.

### Breaking

- **State moved into profiles.** v0.1 kept `policy.json`, `ledger.jsonl` and
  `cache/` at the root of `~/.x402`. v0.2 uses
  `~/.x402/mainnet/` and `~/.x402/testnet/`, each with its own policy, ledger,
  cache and lock. The wallet keys (`keys/evm.key`, `keys/svm.key`) are shared.
- **Legacy state is refused, not migrated.** If a root `policy.json`,
  `ledger.jsonl` or `cache/` is present, every command exits `5` and names the
  paths. Nothing is read, overwritten or silently ignored. Manual fix: move
  the old files into `testnet/`, run `x402-buy init` to add the closed mainnet
  policy, or delete them and re-init.
- **Mainnet is the default.** `x402-buy pay`, `receipts` and `resolve` use the
  mainnet profile unless `--testnet` is passed. The mainnet policy starts with
  every cap at zero, an empty `allow` and `confirmAbove: 0`.
- **Mainnet `allow` entries must name their network.** On mainnet every entry
  needs `network: "base"` or `network: "solana"`; a testnet network is
  rejected. On testnet the field stays optional, so v0.1 policies keep working
  after being moved.
- **Mainnet seller wraps need consent.** `x402-sell wrap` on a mainnet network
  prints the network, price, `payTo` and target and requires the price to be
  typed. No TTY exits `3` and writes nothing. `--accept-real-money` skips the
  prompt and is valid only with explicit `--price` and `--pay-to` on mainnet;
  it is a usage error on testnet.

### Added

- Base and Solana mainnet for buying and selling: `eip155:8453` and
  `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` with their mainnet USDC.
- Coinbase CDP facilitator for mainnet sellers
  (`@coinbase/cdp-sdk@1.62.0`). Credentials live in
  `~/.x402/facilitator.json` (mode `0600`) or at
  `X402_FACILITATOR_CREDENTIALS`. x402.org remains the zero-setup testnet
  facilitator and is refused by name on mainnet.
- Seller-side network table with the Solana ATA check for both Devnet and
  mainnet mints.
- `x402-sell` exit code `3` for a denied real-money consent.
- `CHANGELOG.md`, shipped in the npm tarball and the public mirror.

### Changed

- `X402_RPC_URL` is documented and treated as transport only: it never changes
  the network, the USDC asset or the signed domain.
- The seller README generated by `wrap` describes real USDC, the CDP
  credential file, gasless buyers and the RPC override on mainnet.
- Version 0.2.0.

## 0.1.1

- Packaging and installer fixes; no runtime changes.

## 0.1.0

- First release: testnet-only buying and selling on Base Sepolia and Solana
  Devnet, USDC, `exact`, x402.org facilitator.