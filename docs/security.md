# Security model

**Keep the hot-wallet balance small.** That is the first control and the only
one that still works when the others are bypassed: the policy file is
deterrence, not a boundary, and a shell-capable agent can allocate a pty and
answer its own approval prompt. The controls below raise the cost of an
accident or a prompt injection. They do not turn an agent into a safe
custodian of a large balance. v0.2 supports **mainnet** (Base or Solana
mainnet) and **testnet** (Base Sepolia or Solana Devnet), USDC, the `exact`
scheme. Mainnet moves real money and the loss is real.

The controls, in order:

1. a small hot-wallet balance;
2. spend limits enforced in code, per profile, from a policy the user edits;
3. typed-amount approval above a threshold;
4. key and facilitator-credential hygiene outside the project.

## The profile boundary

Each profile is a separate directory with its own policy, ledger, cache and
lock:

```
~/.x402/mainnet/{policy.json,ledger.jsonl,cache/,lock}
~/.x402/testnet/{policy.json,ledger.jsonl,cache/,lock}
```

Mainnet is the default; `--testnet` selects the testnet profile. A mainnet
payment can never be charged to the testnet budget, and a testnet offer is
refused by the mainnet profile even when the host is allowlisted in testnet.
Both policies are created **closed**: every cap is zero, `allow` is empty, and
the mainnet policy also starts with `confirmAbove: 0`, so every mainnet payment
needs a typed approval until the user lowers that guard deliberately. The two
profiles share the wallet keys (`keys/evm.key`, `keys/svm.key`); there is one
identity, two budgets.

A v0.1 layout (`~/.x402/policy.json`, `ledger.jsonl` or `cache/`) is refused
with exit `5`, naming the paths. It is never read, overwritten or silently
ignored. The manual fix is to move the old files into `testnet/`, run
`x402-buy init` to add the closed mainnet policy, or delete them and re-init.
`init` never moves or repairs state on its own.

## Threat table

| Attack | Control |
|---|---|
| Prompt injection inside the 402 body | The body never reaches a prompt; the policy is code |
| Price substitution | `maxPerRequest`, re-checked in the payment hook |
| `payTo` substitution | Optional `payTo` pin per allowlist entry |
| Cross-profile spend (testnet offer on mainnet) | Profile/network match is checked before signing |
| Mainnet entry without a named network | `allow[].network` is required in the mainnet profile |
| Split diversion (`extra.splits`) | Unknown `extra` keys deny |
| Double payment on retry | `requestId` window plus a permanent `unknown` block |
| Budget evasion via `unknown` | `unknown` reserves budget until resolved |
| Policy tampering | `0444` outside the project; documented as deterrence |
| Key on stdout or in logs | Keys are never printed; tests grep all output |
| Redirect after payment | `redirect: "manual"` on the paid request |
| Settlement to an uninitialized ATA | Derived-ATA check for both Solana networks in `wrap` and at server start |
| Two local `pay` processes racing the budget | Advisory lock over the whole `pay()` section, per profile |
| Two waiters taking over one stale lock | Atomic `rename` takeover plus a token-checked release |
| Forged provenance through the seller proxy | `x-forwarded-*`, `forwarded` and `host` stripped |
| SSRF through the proxy path (`//evil.com`, `\`) | Origin rebuilt from the configured target and asserted |
| Replaying the buyer's payment proof upstream | `payment-signature` and `x-payment` stripped |
| Credential leak into a wrapped command | Four-variable child environment, never `process.env` |
| `unknown` silently released | Only `resolved-*` rows resolve; `resolve` refuses other ids |
| Over-long authorization (`validBefore` far future) | `maxTimeoutSeconds > 300` denies |
| Malformed 402 | Strict decode; any parse error denies |
| `x402Version: 1` or missing | Deny before selection |
| `allow` entry trickery (`evil.com@api.example.com`) | Host compared after URL parse, not by substring |
| SVM facilitator fields in `extra` | `feePayer`/`transactionVersions`/blockhash are shape-checked per chain family; `splits` and unknown keys stay denied |
| Mainnet pointed at the testnet facilitator | `x402.org` is refused by name on mainnet |
| Facilitator impersonation by URL | Only the exact CDP and PayAI URLs select a credentialed provider; any other URL is unauthenticated HTTP |
| PayAI token replay or expiry | A fresh EdDSA JWT with a 2-minute TTL is minted per HTTP call, never cached |
| Credentials file readable by another user | `~/.x402/facilitator.json` must be `0600`, checked before use |
| RPC override changing the payment | `X402_RPC_URL` supplies transport and the 402 blockhash; network, USDC asset and signed domain come from the table |

## The policy file is not tamper-proof

`~/.x402/mainnet/policy.json` and `~/.x402/testnet/policy.json` are created
**closed** with mode `0444`, outside any project. This stops an agent that
follows the documented path. It does not stop a shell-capable agent, which can
`chmod` it, edit it, or read the wallet key directly. On Windows the Unix mode
is advisory; the user-profile ACL is the real boundary. The security value is
the bounded balance plus code that refuses to spend, not the file mode.

The five keys are `maxPerRequest`, `dailyBudget`, `dailyCount`, `confirmAbove`
and `allow`. An unknown key is an error, not a shrug: a typo'd `dalyBudget`
must not silently leave spending unbounded. `confirmAbove` above
`maxPerRequest` is rejected because approval could never trigger. In the
mainnet profile every `allow` entry must name `network`; an entry for
`base-sepolia` or `solana-devnet` is rejected. The testnet profile keeps the
v0.1 rule: an entry without `network` may match either testnet network. The
buyer's agent must never edit this file; ask the user.

## The TTY prompt

Above `confirmAbove`, the human must **type the amount**, not `y`. That stops
non-interactive runs, prompt-injected tool calls and accidental overspend. A
non-TTY run is denied with exit `3` and nothing is signed. A shell-capable
agent can allocate a pseudo-terminal and answer its own prompt: typing the
amount raises the bar, it does not remove it.

A mainnet **seller** wrap has the same gate: after validation and before any
file is written, the user types the price. No TTY exits `3` and writes nothing;
`--accept-real-money` is the explicit non-interactive path and requires
`--price` and `--pay-to` on the command line. It is a usage error on testnet.
The prompt prints the network, price, `payTo` and target — all public — never a
key or a credential.

## Unknown outcomes never expire

`unknown` means money may have moved and the rail gave no definite answer. It
never expires, and it reserves budget and daily count on every day it spans.
Only a human running:

```sh
x402-buy resolve <requestId> settled
x402-buy resolve <requestId> failed
```

clears it; add `--testnet` when the payment is in the testnet profile. Do not
retry an `unknown` purchase. `resolve` refuses an id that has no unresolved
`unknown` row.

## The lock

One lock per profile is held across the whole `pay()` call: preflight, probe,
signature, settlement and ledger append. Two local processes therefore cannot
both spend the last of one profile's budget or sign the same request. It
serializes processes on one machine and one home directory. It does not
coordinate two machines, two users or a second wallet; those can still
double-pay.

## One home is one identity

`~/.x402` is one wallet and one key pair. Pointing two agents or two people at
the same home makes them share the wallet, and (per profile) the budget and
ledger. `X402_HOME` exists so tests and CI can isolate a home; it is not a
multi-user feature.

## `payTo` is an optional pin

An `allow` entry may pin `payTo`; a seller that swaps its address between the
advertised endpoint and the `402` is then a hard deny. It cannot stop a
malicious seller asking for a price the policy already allows, and v0.2 ships
no reputation list.

## Keys and facilitator credentials

`keys/evm.key` and `keys/svm.key` are shared by both profiles and are `0600`
inside a `0700` home. Never put a key in a project, a `.env` file, argv, a
prompt or a log. `init --import` reads stdin or `--key-file`; nothing is
echoed. A 64-byte Solana secret is never truncated or repaired: a mismatch is a
rejection.

The seller's Coinbase CDP credentials live in `~/.x402/facilitator.json` (mode
`0600`), or at the path in `X402_FACILITATOR_CREDENTIALS`. The file holds
`apiKeyId` and `apiKeySecret` only; unknown keys and group/other-readable modes
are refused before the SDK is loaded, and no error echoes the secret. The file
is never copied into a generated `paid-api/` project.

## The seller side

`x402-sell` advertises one price and adds no surcharge. The buyer does not pay
gas; the facilitator submits settlement. Testnet settles through
`https://x402.org/facilitator`; mainnet defaults to Coinbase CDP. Pointing a
mainnet network at x402.org is a config error, because that facilitator
settles testnets only.

Mainnet settlement is a real transfer. CDP screens the payment and settlement
can be pending; a seller should expect verification and settlement to be two
separate steps with their own failure modes. Treat a failed or pending
settlement as a support case, not as proof that the buyer did not pay.

A wrapped command runs as the seller's user with a minimal environment
(`PATH`, `HOME`, `LANG`, `TZ`); request data never reaches argv or env, and
payment proofs and caller provenance headers are stripped before the upstream.
That is an injection boundary, not a sandbox: the child can still read the
seller's files, and a malicious command the seller chose to wrap is out of
scope.

A Solana `payTo` is an **owner** public key, not a token account. The server
derives the owner's USDC associated token account for that network's mint
(Devnet or mainnet) and checks it exists before binding a port. An owner
without an ATA cannot receive USDC; create it for about 0.002 SOL and rerun.

`X402_RPC_URL` overrides the Solana RPC used by the read-only ATA check and the
signer's transport. It never changes the CAIP-2 network, the USDC mint or the
signed domain: those come from the network table.

## Known limitations

- **A paused lock holder.** The holder refreshes the lock every 30 seconds, so
  a live `pay()` may legitimately exceed five minutes (a human at the prompt,
  a slow facilitator) without being stolen. The edge is a process that stops
  heartbeating mid-payment: laptop suspend, `SIGSTOP`, a blocked event loop or
  a large clock jump. After five minutes another `pay` treats the lock as
  stale, replaces it and proceeds, so two payments could sign. The loss is
  bounded by that profile's daily budget and the small hot-wallet balance.
  Fixing it properly needs a reservation ledger or a daemon; both were rejected
  as too much complexity for this release.
- **POSIX assumptions.** `0600`/`0700`/`0444`, process-group kill, orphan
  checks and TTY detection behave differently on Windows. Those assertions are
  skipped there and the rest of the suite still runs; the profile ACL, not the
  Unix mode, is the Windows boundary.
- **No independent audit.** The code is small, has no build step, and is
  covered by an adversarial test suite, but it has not been professionally
  audited. Keep mainnet balances small.
- **Buy-side MCP is not in v0.2.** An MCP server is usually stdio with no
  host, so the host allowlist cannot key it honestly.
- **Replay is a retry guard, not a cache.** A cached body is reused only for
  the same request within 120 seconds, or for the same
  `(host, method, path, body, --idempotency-key)` within seven days. A fresh
  `pay` to the same URL pays again.