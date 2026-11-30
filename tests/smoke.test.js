// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const NO_HOME = join(tmpdir(), "x402-smoke-home-does-not-exist");

test("harness runs", () => {
  assert.equal(1 + 1, 2);
});

for (const bin of ["x402-buy", "x402-sell", "x402-install"]) {
  const file = fileURLToPath(new URL(`../bin/${bin}.mjs`, import.meta.url));
  /** @param {string[]} args */
  const run = (args) =>
    spawnSync(process.execPath, [file, ...args], {
      encoding: "utf8",
      env: { ...process.env, X402_HOME: NO_HOME },
    });

  test(`${bin} --help exits 0 with no wallet, policy or network`, () => {
    const r = run(["--help"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^Usage: ${bin}`));
    assert.equal(r.stderr, "");
  });

  test(`${bin} refuses an unknown command`, () => {
    const r = run(["frobnicate"]);
    assert.equal(r.status, 5);
    // The installer is implemented now; the other two still say so plainly.
    assert.match(r.stderr, bin === "x402-install" ? /unknown argument/ : /not implemented/);
  });
}
