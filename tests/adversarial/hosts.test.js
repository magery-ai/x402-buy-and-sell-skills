// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { base58 } from "@scure/base";
import { HostDenied, normalizeHost, selectAllowEntry } from "../../src/shared/hosts.js";
import { PolicyError } from "../../src/shared/policy.js";

const EVM_PIN = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const SVM_PIN = base58.encode(new Uint8Array(32).fill(7));
const allow = [{ host: "api.example.com" }, { host: "API.Example.COM.:443" }, { host: "127.0.0.1:4021" }];

/** @param {string} u @param {string} [payTo] */
const select = (u, payTo = "0xabc") => selectAllowEntry(allow, new URL(u), payTo);

test("normalizeHost lowercases, strips one trailing dot and the default port", () => {
  assert.equal(normalizeHost(new URL("https://API.Example.COM./x")), "api.example.com");
  assert.equal(normalizeHost(new URL("https://api.example.com:443/x")), "api.example.com");
  assert.equal(normalizeHost(new URL("http://api.example.com:80/x")), "api.example.com");
});

test("normalizeHost keeps a port that is not the default for its scheme", () => {
  assert.equal(normalizeHost(new URL("https://api.example.com:8443/x")), "api.example.com:8443");
  assert.equal(normalizeHost(new URL("http://api.example.com:443/x")), "api.example.com:443");
  assert.equal(normalizeHost(new URL("https://[::1]:4021/x")), "[::1]:4021");
});

test("normalizeHost canonicalises IDN the way URL does", () => {
  assert.equal(normalizeHost(new URL("https://münchen.example/x")), "xn--mnchen-3ya.example");
});

test("allows the allowlisted host in every spelling", () => {
  for (const ok of [
    "https://api.example.com/x",
    "https://API.EXAMPLE.COM/x",
    "https://api.example.com.:443/x",
    "https://api.example.com:443/x",
  ]) {
    assert.doesNotThrow(() => select(ok), `denied ${ok}`);
  }
});

test("loopback may use http; the entry port must still match", () => {
  assert.doesNotThrow(() => select("http://127.0.0.1:4021/x"));
  assert.throws(() => select("http://127.0.0.1:9999/x"), HostDenied);
});

test("suffix, prefix and userinfo tricks are denied", () => {
  for (const bad of [
    "https://127.0.0.1.evil.com/x",
    "https://api.example.com@evil.com/x",
    "https://evil.com@api.example.com/x",
    "https://api.example.com.evil.com/x",
    "https://notapi.example.com/x",
  ]) {
    assert.throws(() => select(bad), HostDenied, `allowed ${bad}`);
  }
});

test("userinfo is a reason of its own, not a host mismatch", () => {
  // evil.com@api.example.com resolves to the allowlisted host, so a host-only
  // check would pass it. Credentials in a paid URL are their own red flag.
  assert.throws(
    () => select("https://evil.com@api.example.com/x"),
    (e) => e instanceof HostDenied && e.reason === "userinfo",
  );
});

test("scheme must be https, except for loopback", () => {
  for (const bad of ["http://api.example.com/x", "file:///etc/passwd", "ftp://api.example.com/x"]) {
    assert.throws(() => select(bad), (e) => e instanceof HostDenied && e.reason === "scheme", `allowed ${bad}`);
  }
});

test("a non-default port is a different entry", () => {
  assert.throws(
    () => select("https://api.example.com:8443/x"),
    (e) => e instanceof HostDenied && e.reason === "host",
  );
});

test("an empty allowlist denies everything", () => {
  assert.throws(() => selectAllowEntry([], new URL("https://api.example.com/x"), "0xabc"), HostDenied);
});

test("HostDenied is a PolicyError, so the CLI maps it to exit 2", () => {
  const err = new HostDenied("host", "no entry");
  assert.ok(err instanceof PolicyError);
  assert.equal(err.reason, "host");
  assert.equal(err.name, "HostDenied");
});

test("a matching payTo pin returns the entry that pinned it", () => {
  const pinned = [{ host: "a.example", payTo: EVM_PIN }];
  const got = selectAllowEntry(pinned, new URL("https://a.example/x"), EVM_PIN);
  assert.equal(got.payTo, EVM_PIN);
});

test("an EVM pin matches the response address case-insensitively", () => {
  const pinned = [{ host: "a.example", payTo: EVM_PIN }];
  assert.doesNotThrow(() => selectAllowEntry(pinned, new URL("https://a.example/x"), EVM_PIN.toLowerCase()));
});

test("a base58 pin is byte-exact: one flipped character denies", () => {
  const other = SVM_PIN.slice(0, -1) + (SVM_PIN.endsWith("a") ? "b" : "a");
  const pinned = [{ host: "s.example", payTo: SVM_PIN }];
  assert.doesNotThrow(() => selectAllowEntry(pinned, new URL("https://s.example/x"), SVM_PIN));
  assert.throws(() => selectAllowEntry(pinned, new URL("https://s.example/x"), other), HostDenied);
});

test("a payTo mismatch is reported as payTo, not as a host problem", () => {
  const pinned = [{ host: "a.example", payTo: EVM_PIN }];
  assert.throws(
    () => selectAllowEntry(pinned, new URL("https://a.example/x"), "0x0000000000000000000000000000000000000001"),
    (e) => e instanceof HostDenied && e.reason === "payTo",
  );
});

test("an unpinned entry accepts any payTo", () => {
  assert.doesNotThrow(() => selectAllowEntry([{ host: "a.example" }], new URL("https://a.example/x"), "0xdead"));
});

test("a loose duplicate cannot un-pin a pinned host", () => {
  // If order decided this, appending "a.example" would silently disable the
  // pin. Any pin for the host is binding, whatever else the user listed.
  const both = [{ host: "a.example", payTo: EVM_PIN }, { host: "a.example" }];
  assert.throws(
    () => selectAllowEntry(both, new URL("https://a.example/x"), "0x0000000000000000000000000000000000000001"),
    (e) => e instanceof HostDenied && e.reason === "payTo",
  );
  assert.equal(selectAllowEntry(both, new URL("https://a.example/x"), EVM_PIN).payTo, EVM_PIN);
});

test("selection does not depend on the order of allow entries", () => {
  const shuffled = [{ host: "b.example" }, { host: "api.example.com" }, { host: "API.Example.COM.:443" }];
  const hit = selectAllowEntry(shuffled, new URL("https://api.example.com/x"), "0xabc");
  assert.match(hit.host, /api\.example\.com/i);
});