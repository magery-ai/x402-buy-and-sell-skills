// The release surface: the npm identity, the commands users copy, and the
// bootstrap workflow. A rename that misses one of these ships an install line
// that resolves to a package nobody owns, so the pieces are pinned here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
/** @param {string} rel @returns {string} */
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const pkg = JSON.parse(read("package.json"));
const NAME = "@magery-ai/x402-buy-and-sell-skills";
// The mirror is generated without this workflow only if it predates the OIDC
// release path, so the check skips when the file is absent.
const WORKFLOW = join(ROOT, ".github", "workflows", "release.yml");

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
  const wf = read(".github/workflows/release.yml");
  assert.match(wf, /\n  workflow_dispatch:/);
  assert.doesNotMatch(wf, /\n  (push|release|tags?):/);
  assert.match(wf, /permissions:\n  id-token: write\n  contents: read/);
  assert.match(wf, /npm publish --access public/);
  assert.match(wf, /npm install -g npm@11\.\d+\.\d+/);
  assert.doesNotMatch(wf, /NODE_AUTH_TOKEN|secrets\.NPM_TOKEN/);
});
