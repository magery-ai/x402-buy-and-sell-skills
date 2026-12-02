// @ts-check
// SECURITY.md is the front door for a vulnerability report. It must name a
// private channel, the supported line, and the threat model, and it must ship
// in the tarball and the mirror.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
/** @param {string} rel @returns {string} */
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const ADVISORY = "https://github.com/magery-ai/x402-buy-and-sell-skills/security/advisories/new";
const THREAT_MODEL = "https://github.com/magery-ai/x402-buy-and-sell-skills/blob/main/docs/security.md";

test("SECURITY.md names the private channel, the supported line and the threat model", () => {
  const text = read("SECURITY.md");
  assert.match(text, /^# Security Policy/m);
  assert.match(text, /0\.2\.x/);
  assert.ok(text.includes(ADVISORY), "the GitHub advisory URL is missing");
  assert.match(text, /do not open a public issue/i);
  assert.ok(text.includes(THREAT_MODEL), "the threat-model link is missing");
  assert.ok(text.trim().split("\n").length <= 150, "SECURITY.md is over 150 lines");
});

test("SECURITY.md ships in npm and the public mirror", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.ok(pkg.files.includes("SECURITY.md"), "package.json files is missing SECURITY.md");
  assert.match(read("scripts/check-package.mjs"), /const FILES = \[[^\]]*"SECURITY\.md"/);
  assert.match(read("scripts/check-install.mjs"), /SECURITY\\?\.md/);
  // The mirror whitelist lives in scripts/publish.sh, which is workshop-only.
  // publish.test.js asserts it through the real dry run, so this file does not
  // read the script (the mirror has no copy).
});