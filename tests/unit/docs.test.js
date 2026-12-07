// @ts-check
// The published docs are part of the release contract: an agent reads them as
// instructions, so stale "testnet-only" wording is a bug, not a typo. These
// assertions run on the files that ship, not on the plan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
/** @param {string} rel @returns {string} */
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const BASE_MAINNET_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SOL_MAINNET_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MAINNET_CAIP2 = ["eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"];
const TESTNET_CAIP2 = ["eip155:84532", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"];

const PUBLIC_DOCS = [
  "README.md",
  "docs/security.md",
  "skills/x402-buy/SKILL.md",
  "skills/x402-buy/references/networks.md",
  "skills/x402-buy/references/security.md",
  "skills/x402-sell/SKILL.md",
  "skills/x402-sell/references/networks.md",
  "skills/x402-sell/references/mcp-guide.md",
];

test("no public doc still calls the project testnet-only or plans mainnet for 0.2", () => {
  for (const rel of PUBLIC_DOCS) {
    const text = read(rel);
    assert.doesNotMatch(text, /testnet-only/i, `${rel} still says testnet-only`);
    assert.doesNotMatch(text, /planned\s+0\.2/i, `${rel} still plans mainnet for 0.2`);
    assert.doesNotMatch(text, /do not point (it|this) at mainnet/i, `${rel} still prohibits mainnet`);
    assert.doesNotMatch(text, /no mainnet path/i, `${rel} still denies a mainnet path`);
  }
});

test("the README table has both testnets and both mainnets with the right USDC", () => {
  const text = read("README.md");
  for (const name of ["Base mainnet", "Solana mainnet", "Base Sepolia", "Solana Devnet"]) {
    assert.ok(text.includes(name), `README table is missing ${name}`);
  }
  assert.ok(text.includes(BASE_MAINNET_USDC), "README is missing the Base mainnet USDC contract");
  assert.ok(text.includes(SOL_MAINNET_USDC), "README is missing the Solana mainnet USDC mint");
});

test("each skill's network table covers all four networks with mainnet assets", () => {
  for (const rel of ["skills/x402-buy/references/networks.md", "skills/x402-sell/references/networks.md"]) {
    const text = read(rel);
    for (const caip2 of [...MAINNET_CAIP2, ...TESTNET_CAIP2]) {
      assert.ok(text.includes(caip2), `${rel} is missing ${caip2}`);
    }
    assert.ok(text.includes(BASE_MAINNET_USDC), `${rel} is missing the Base mainnet USDC contract`);
    assert.ok(text.includes(SOL_MAINNET_USDC), `${rel} is missing the Solana mainnet USDC mint`);
  }
});

test("the README and both skills document the profile boundary and the flags", () => {
  const readme = read("README.md");
  assert.match(readme, /--testnet/);
  assert.match(readme, /--accept-real-money/);
  assert.match(readme, /\$0\.01/);
  assert.match(readme, /CDP|Coinbase/);
  for (const rel of ["skills/x402-buy/SKILL.md", "skills/x402-sell/SKILL.md"]) {
    const text = read(rel);
    assert.match(text, /mainnet/, `${rel} does not mention mainnet`);
    assert.match(text, /testnet/, `${rel} does not mention testnet`);
  }
  // Only the buyer owns profile state; the seller must still be explicit that
  // its network choice is either mainnet or testnet.
  const buy = read("skills/x402-buy/SKILL.md");
  assert.match(buy, /testnet\//);
  assert.match(buy, /mainnet\//);
});

test("the buy skill states the allow[].network rule and that RPC is transport only", () => {
  const skill = read("skills/x402-buy/SKILL.md");
  const networks = read("skills/x402-buy/references/networks.md");
  assert.match(skill + networks, /allow\[\]\.network|allow.*network/i);
  assert.match(skill + networks, /transport only|transport-only/i);
  assert.match(skill + networks, /unsigned|signed domain|EIP-712|domain/i);
});

test("the sell skill documents exit 3 and mainnet facilitator credentials", () => {
  const skill = read("skills/x402-sell/SKILL.md");
  const networks = read("skills/x402-sell/references/networks.md");
  assert.match(skill, /\|\s*`?3`?\s*\|/, "the seller exit-code table does not list 3");
  assert.match(skill + networks, /facilitator\.json/);
  assert.match(skill + networks, /0600/);
  assert.match(skill + networks, /transport only|transport-only/i);
});

test("the security doc describes the profile boundary and real-money controls", () => {
  const text = read("docs/security.md");
  assert.match(text, /mainnet\//);
  assert.match(text, /testnet\//);
  assert.match(text, /confirmAbove`?:?\s*0|confirmAbove.*zero/i);
  assert.match(text, /facilitator\.json/);
  assert.match(text, /0600/);
  assert.match(text, /real (USDC|money)|real-loss|real loss/i);
});

test("public docs do not claim the templates were independently audited", () => {
  for (const rel of PUBLIC_DOCS) {
    assert.doesNotMatch(read(rel), /audited templates/i, `${rel} calls the templates audited`);
  }
  assert.doesNotMatch(read("src/sell/generated.js"), /audited templates/i, "generated README calls the templates audited");
  // "auditable" is a property of readable code, not a claim that an audit happened.
  assert.match(read("README.md"), /auditable/);
});

test("CHANGELOG 0.2.0 names the breaking changes and the manual fix", () => {
  const text = read("CHANGELOG.md");
  assert.match(text, /^##\s*0\.2\.0/m);
  assert.match(text, /Breaking/i);
  assert.match(text, /testnet\//);
  assert.match(text, /mainnet\//);
  assert.match(text, /--testnet/);
  assert.match(text, /legacy|v0\.1/i);
  assert.match(text, /move|manual/i);
  assert.match(text, /CDP|Coinbase/);
});

test("CHANGELOG 0.2.1 names the SVM fixes and the PayAI adapter", () => {
  const text = read("CHANGELOG.md");
  assert.match(text, /^##\s*0\.2\.1/m);
  assert.match(text, /feePayer/);
  assert.match(text, /transactionVersions/);
  assert.match(text, /recentBlockhash|rpcUrl/);
  assert.match(text, /PayAI/);
});

test("CHANGELOG 0.2.2 names the pre-launch fixes", () => {
  const text = read("CHANGELOG.md");
  assert.match(text, /^##\s*0\.2\.2/m);
  assert.match(text, /full MIT|MIT License/i);
  assert.match(text, /SECURITY\.md/);
  assert.match(text, /8\.23\.1/);
  assert.match(text, /demo\.(gif|cast)/);
  assert.match(text, /resolved-failed/);
  assert.match(text, /absolute|raw\.githubusercontent/i);
  assert.match(text, /reviewed|templates in this repo/i);
});

test("the version and ship gates include 0.2.5 and CHANGELOG.md", () => {
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(pkg.version, "0.2.5");
  assert.equal(lock.version, pkg.version, "package-lock root version drifted");
  assert.equal(lock.packages[""].version, pkg.version, "package-lock packages[''] version drifted");
  assert.ok(pkg.files.includes("CHANGELOG.md"), "package.json files is missing CHANGELOG.md");
  const checkPackage = read("scripts/check-package.mjs");
  assert.match(checkPackage, /const FILES = \[[^\]]*"CHANGELOG\.md"/);
  const checkInstall = read("scripts/check-install.mjs");
  assert.match(checkInstall, /CHANGELOG\\\.md|CHANGELOG\.md/);
});
test("the seller docs explain facilitator costs, keys and the anonymous PayAI tier", () => {
  const networks = read("skills/x402-sell/references/networks.md");
  const readme = read("README.md");
  for (const [name, text] of [["networks.md", networks], ["README.md", readme]]) {
    assert.match(text, /facilitator/i, `${name} has no facilitator section`);
    // The buyer never holds facilitator credentials: the facilitator pays gas.
    assert.match(text, /buyer[^.]*no facilitator|no facilitator[^.]*buyer|buyers? (need|needs) no facilitator/i, `${name} does not say buyers need no facilitator credentials`);
    // Testnet is free and keyless.
    assert.match(text, /x402\.org/, `${name} does not name the testnet facilitator`);
    assert.match(text, /free/i, `${name} does not say testnet is free`);
    assert.match(text, /no (account|signup|keys?|credentials)/i, `${name} does not say testnet needs no keys`);
    // PayAI: 1,000 free credits, no key, then $1 = 1,000.
    assert.match(text, /1,000 free credits/i, `${name} is missing the PayAI free tier`);
    assert.match(text, /no (signup|account)/i, `${name} does not say PayAI starts without an account`);
    assert.match(text, /no API key|no key/i, `${name} does not say PayAI starts without a key`);
    assert.match(text, /1,000 credits/i, `${name} is missing the PayAI top-up rate`);
    assert.match(text, /\$1/, `${name} is missing the PayAI price`);
    assert.match(text, /merchant\.payai\.network/, `${name} is missing the PayAI merchant dashboard`);
    // CDP alternative.
    assert.match(text, /1,000 (transactions|tx)\/month|1,000 transactions a month/i, `${name} is missing the CDP free allowance`);
    assert.match(text, /Coinbase account/i, `${name} does not name the CDP account requirement`);
    assert.match(text, /API key/i, `${name} does not name the CDP key requirement`);
    // Where the key lives and how it is protected.
    assert.match(text, /~\/\.x402\/facilitator\.json/, `${name} is missing the credentials path`);
    assert.match(text, /0600/, `${name} is missing the credentials file mode`);
    assert.match(text, /apiKeyId/, `${name} is missing apiKeyId`);
    assert.match(text, /apiKeySecret/, `${name} is missing apiKeySecret`);
    assert.match(text, /never[^.]*project|not in the project/i, `${name} does not keep the file out of the project`);
  }
  // The facts cite the PayAI docs.
  for (const url of ["https://docs.payai.network/x402/facilitators/pricing", "https://docs.payai.network/x402/facilitators/authentication"]) {
    assert.ok(networks.includes(url), `networks.md is missing ${url}`);
    assert.ok(readme.includes(url), `README.md is missing ${url}`);
  }
});

test("CHANGELOG 0.2.3 records the anonymous PayAI tier", () => {
  const text = read("CHANGELOG.md");
  assert.match(text, /^##\s*0\.2\.3/m);
  assert.doesNotMatch(text, /^##\s*0\.2\.3.*unreleased/im);
  assert.match(text, /PayAI/);
  assert.match(text, /anonymous|no (account|key|credentials)/i);
});
