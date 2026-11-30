// The release surface: the npm identity, the commands users copy, and the
// bootstrap workflow. A rename that misses one of these ships an install line
// that resolves to a package nobody owns, so the pieces are pinned here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
// Windows checkouts convert text files to CRLF, so every assertion below works
// on normalized text instead of pinning the checkout's line endings.
/** @param {string} text @returns {string} */
const normalize = (text) => text.replace(/\r\n/g, "\n");
/** @param {string} rel @returns {string} */
const read = (rel) => normalize(readFileSync(join(ROOT, rel), "utf8"));
const pkg = JSON.parse(read("package.json"));
const NAME = "@magery-ai/x402-buy-and-sell-skills";
// The mirror is generated without this workflow only if it predates the OIDC
// release path, so the check skips when the file is absent.
const WORKFLOW = join(ROOT, ".github", "workflows", "release.yml");

/** @param {string} wf @returns {void} */
function assertOidcWorkflow(wf) {
  const text = normalize(wf);
  assert.match(text, /\n  workflow_dispatch:/);
  assert.doesNotMatch(text, /\n  (push|release|tags?):/);
  assert.match(text, /permissions:\n  id-token: write\n  contents: read/);
  assert.match(text, /npm publish --access public/);
  const npmPin = /npm install -g npm@(\d+)\.(\d+)\.(\d+)/.exec(text);
  assert.ok(npmPin, "the workflow pins an npm version");
  const [major, minor] = npmPin.slice(1).map(Number);
  assert.ok(major > 11 || (major === 11 && minor >= 5), "OIDC publishing needs npm >= 11.5.1");
  assert.doesNotMatch(text, /NODE_AUTH_TOKEN|secrets\.NPM_TOKEN/);
}

test("the package is published under the magery-ai scope", () => {
  assert.equal(pkg.name, NAME);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(pkg.bin, {
    "x402-buy": "bin/x402-buy.mjs",
    "x402-sell": "bin/x402-sell.mjs",
    "x402-install": "bin/x402-install.mjs",
  });
});

test("the README install command and npm links use the scoped name", () => {
  const readme = read("README.md");
  assert.match(readme, /npm install -g @magery-ai\/x402-buy-and-sell-skills\b/);
  assert.match(readme, /img\.shields\.io\/npm\/v\/@magery-ai\/x402-buy-and-sell-skills\b/);
  assert.match(readme, /npmjs\.com\/package\/@magery-ai\/x402-buy-and-sell-skills\b/);
  assert.doesNotMatch(readme, /npm install -g x402-buy-and-sell-skills\b/);
});

test("the release workflow is manual-only and publishes public with OIDC", { skip: !existsSync(WORKFLOW) }, () => {
  assertOidcWorkflow(read(".github/workflows/release.yml"));
});

test("the workflow assertions survive a CRLF checkout", { skip: !existsSync(WORKFLOW) }, () => {
  assertOidcWorkflow(read(".github/workflows/release.yml").replace(/\n/g, "\r\n"));
});