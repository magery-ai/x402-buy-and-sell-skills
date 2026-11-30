# Security model

The controls, in order: a **small hot-wallet balance**, then **code-enforced
spend limits**, then **typed-amount approval** above a threshold, then **key
hygiene**. No single one is a wall.

## The policy file is not tamper-proof

`~/.x402/policy.json` is created closed (zero caps, empty `allow`) and mode
`0444`, outside any project. It stops an agent that follows the documented
path. It does **not** stop a shell-capable agent: that agent can `chmod` it,
edit it, or read the key directly. On Windows the Unix mode is advisory and
the profile ACL is the real boundary. Never edit the file on the user's
behalf; ask them.

## The TTY prompt

Above `confirmAbove`, the human must type the amount. That stops
non-interactive runs, prompt-injected tool calls and accidental overspend. A
shell-capable agent can allocate a pseudo-terminal and answer its own prompt;
typing the amount raises the bar, it does not remove it.

## Unknown outcomes

`unknown` means money may have moved and the rail did not give a definite
answer. It never expires and reserves budget and daily count on every day it
spans. Only a human running `x402-buy resolve <requestId> settled|failed`
clears it. Do not retry an `unknown` purchase.

## The lock

One `~/.x402/lock` is held across the whole `pay()` call, so two local
processes cannot both spend the last of the budget or sign the same request.
It serializes one machine and one home. It does not coordinate two machines,
two users or a second wallet. A process that stops heartbeating mid-payment
can be replaced as stale after five minutes; the loss is bounded by the
budget and the balance.

## One home is one identity

`~/.x402` is one wallet, one budget and one ledger. Do not point two agents or
two people at the same home unless they intend to share all three. `X402_HOME`
exists for tests and isolation.

## Keys

`keys/evm.key` and `keys/svm.key` are `0600` inside a `0700` home. Never put a
key in a project, a `.env` file, argv, a prompt or a log. `init --import`
reads stdin or `--key-file`; nothing is echoed. A 64-byte Solana secret is
never truncated or repaired: a mismatch is a rejection.

## payTo is a pin, not a catalog

An `allow` entry may pin `payTo`; a swap between the advertised endpoint and
the `402` is then a hard deny. It cannot stop a malicious seller asking for a
price the policy allows, and v0.1 ships no curated address list.

## Replay

A cached body is reused only for the same request within 120 seconds, or for
the same `(host, method, path, body, --idempotency-key)` within seven days. A
fresh `pay` to the same URL pays again; replay is a retry guard, not a cache.

Buy-side MCP is deferred to 0.2: an MCP server is usually stdio with no host,
so the host allowlist cannot key it honestly.