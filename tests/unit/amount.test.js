// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { AmountError, formatUsdc, lte, parseUsdc } from "../../src/shared/amount.js";

// Money is bigint micro-USDC everywhere: a Number would lose cents
// at 2^53 micro-USDC, which is ~9 billion USDC, so the parser must never touch
// floating point. These cases pin the decimal-string contract at both ends.

test("parses whole and fractional USDC to micro-USDC", () => {
  assert.equal(parseUsdc("1"), 1_000_000n);
  assert.equal(parseUsdc("0.001"), 1_000n);
  assert.equal(parseUsdc("0.1"), 100_000n);
  assert.equal(parseUsdc("0.000001"), 1n);
  assert.equal(parseUsdc("0"), 0n);
});

test("keeps six-decimal precision beyond Number.MAX_SAFE_INTEGER", () => {
  // 123,456,789.123456 USDC is 123456789123456 micro-USDC; parseInt on the
  // concatenated digits would still be exact, but Number(...) would not.
  assert.equal(parseUsdc("123456789.123456"), 123_456_789_123_456n);
});

test("rejects more than six decimal places", () => {
  assert.throws(() => parseUsdc("0.0000001"), AmountError);
});

test("rejects signs, exponents, whitespace and non-ASCII digits", () => {
  for (const bad of ["-1", "+1", "1e3", "1E3", " 1", "1 ", "1 000", "1,000", "0x10", "１"]) {
    assert.throws(() => parseUsdc(bad), AmountError, `accepted ${JSON.stringify(bad)}`);
  }
});

test("rejects empty and dot-only forms instead of guessing", () => {
  for (const bad of ["", ".", "1.", ".5", "--1", "1.2.3"]) {
    assert.throws(() => parseUsdc(bad), AmountError, `accepted ${JSON.stringify(bad)}`);
  }
});

test("formats micro-USDC as six decimals and never trims", () => {
  assert.equal(formatUsdc(10_000n), "0.010000");
  assert.equal(formatUsdc(0n), "0.000000");
  assert.equal(formatUsdc(1n), "0.000001");
  assert.equal(formatUsdc(1_000_000n), "1.000000");
  assert.equal(formatUsdc(123_456_789_123_456n), "123456789.123456");
});

test("round-trips every formatted amount", () => {
  for (const v of [0n, 1n, 999_999n, 1_000_000n, 123_456_789_123_456n]) {
    assert.equal(parseUsdc(formatUsdc(v)), v);
  }
});

test("compares without coercing to Number", () => {
  assert.equal(lte(1n, 1n), true);
  assert.equal(lte(1n, 2n), true);
  assert.equal(lte(2n, 1n), false);
  assert.equal(lte(0n, 0n), true);
  assert.equal(lte(123_456_789_123_456n, 123_456_789_123_457n), true);
});

test("AmountError is a distinct, catchable class", () => {
  const err = new AmountError("bad");
  assert.ok(err instanceof Error);
  assert.equal(err.name, "AmountError");
});