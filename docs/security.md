# Security model

**Keep the hot-wallet balance small.** That is the first control and the only
one that still works when the others are bypassed: the policy file is
deterrence, not a boundary, and a shell-capable agent can allocate a pty and
answer its own approval prompt. The controls below raise the cost of an
accident or a prompt injection. They do not turn an agent into a safe
custodian of a large balance. v0.1 is **testnet-only**: Base Sepolia or Solana
Devnet, USDC, the `exact` scheme. Do not point it at mainnet.

The controls, in order:

1. a small hot-wallet balance;
2. spend limits enforced in code, from a policy the user edits;
3. typed-amount approval above a threshold;
4. key hygiene outside the project.

## Threat table

| Attack | Control |
|---|---|
| Prompt injection inside the 402 body | The body never reaches a prompt; the policy is code |
| Price substitution | `maxPerRequest`, re-checked in the payment hook |
| `payTo` substitution | Optional `payTo` pin per allowlist entry |
| Split diversion (`extra.splits`) | Unknown `extra` keys deny |
| Double payment on retry | `requestId` window plus a permanent `unknown` block |
| Budget evasion via `unknown` | `unknown` reserves budget until resolved |
| Policy tampering | `0444` outside the project; documented as deterrence |
| Key on stdout or in logs | Keys are never printed; tests grep all output |
| Redirect after payment | `redirect: "manual"` on the paid request |
| Settlement to an uninitialized ATA | Derived-ATA check in `wrap` and at server start |
| Two local `pay` processes racing the budget | Advisory lock over the whole `pay()` section |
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

## The policy file is not tamper-proof

`~/.x402/policy.json` is created **closed**: every cap is zero, `allow` is
empty, and the file is mode `0444`, outside any project. It stops an agent
that follows the documented path. It does not stop a shell-capable agent,
which can `chmod` it, edit it, or read the wallet key directly. On Windows the
Unix mode is advisory; the user-profile ACL is the real boundary. The
security value is the bounded balance plus code that refuses to spend, not
the file mode.

The five keys are `maxPerRequest`, `dailyBudget`, `dailyCount`, `confirmAbove`
and `allow`. An unknown key is an error, not a shrug: a typo'd `dalyBudget`
must not silently leave spending unbounded. `confirmAbove` above
`maxPerRequest` is rejected because approval could never trigger. The buyer's
agent must never edit this file; ask the user.

## The TTY prompt

Above `confirmAbove`, the human must **type the amount**, not `y`. That stops
non-interactive runs, prompt-injected tool calls and accidental overspend. A
non-TTY run is denied with exit `3` and nothing is signed. A shell-capable
agent can allocate a pseudo-terminal and answer its own prompt: typing the
amount raises the bar, it does not remove it.

## Unknown outcomes never expire

`unknown` means money may have moved and the rail gave no definite answer. It
never expires, and it reserves budget and daily count on every day it spans.
Only a human running:

```sh
x402-buy resolve <requestId> settled
x402-buy resolve <requestId> failed
```

clears it. Do not retry an `unknown` purchase. `resolve` refuses an id that
has no unresolved `unknown` row.

## The lock

One `~/.x402/lock` is held across the whole `pay()` call: preflight, probe,
signature, settlement and ledger append. Two local processes therefore cannot
both spend the last of the budget or sign the same request. It serializes
processes on one machine and one home directory. It does not coordinate two
machines, two users or a second wallet; those can still double-pay.

## One home is one identity

`~/.x402` is one wallet, one budget and one ledger. Pointing two agents or two
people at the same home makes them share all three. `X402_HOME` exists so
tests and CI can isolate a home; it is not a multi-user feature.

## `payTo` is an optional pin

An `allow` entry may pin `payTo`; a seller that swaps its address between the
advertised endpoint and the `402` is then a hard deny. It cannot stop a
malicious seller asking for a price the policy already allows, and v0.1 ships
no reputation list.

## Keys

`keys/evm.key` and `keys/svm.key` are `0600` inside a `0700` home. Never put a
key in a project, a `.env` file, argv, a prompt or a log. `init --import`
reads stdin or `--key-file`; nothing is echoed. A 64-byte Solana secret is
never truncated or repaired: a mismatch is a rejection.

## The seller side

`x402-sell` advertises one price and adds no surcharge. The buyer does not pay
gas; the facilitator submits settlement. A wrapped command runs as the
seller's user with a minimal environment (`PATH`, `HOME`, `LANG`, `TZ`);
request data never reaches argv or env, and payment proofs and caller
provenance headers are stripped before the upstream. That is an injection
boundary, not a sandbox: the child can still read the seller's files, and a
malicious command the seller chose to wrap is out of scope.

A Solana `payTo` is an **owner** public key, not a token account. The server
derives the owner's USDC associated token account and checks it exists before
binding a port. An owner without an ATA cannot receive USDC; create it for
about 0.002 SOL and rerun.

## Known limitations

- **A paused lock holder.** The holder refreshes the lock every 30 seconds, so
  a live `pay()` may legitimately exceed five minutes (a human at the prompt,
  a slow facilitator) without being stolen. The edge is a process that stops
  heartbeating mid-payment: laptop suspend, `SIGSTOP`, a blocked event loop or
  a large clock jump. After five minutes another `pay` treats the lock as
  stale, replaces it and proceeds, so two payments could sign. The loss is
  bounded by the daily budget and the small hot-wallet balance. Fixing it
  properly needs a reservation ledger or a daemon; both were rejected for
  v0.1 as too much complexity for a testnet-only release.
- **POSIX assumptions.** `0600`/`0700`/`0444`, process-group kill, orphan
  checks and TTY detection behave differently on Windows. Those assertions are
  skipped there and the rest of the suite still runs; the profile ACL, not the
  Unix mode, is the Windows boundary.
- **No independent audit.** The code is small, has no build step, and is
  covered by an adversarial test suite (239 tests at the time of writing),
  but it has not been professionally audited. Treat v0.1 as a testnet tool.
- **Buy-side MCP is not in v0.1.** An MCP server is usually stdio with no
  host, so the host allowlist cannot key it honestly.
- **Replay is a retry guard, not a cache.** A cached body is reused only for
  the same request within 120 seconds, or for the same
  `(host, method, path, body, --idempotency-key)` within seven days. A fresh
  `pay` to the same URL pays again.