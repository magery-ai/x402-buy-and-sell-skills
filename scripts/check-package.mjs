#!/usr/bin/env node
// Package-shape gate. Fails on install- or build-time
// scripts, loose version ranges, a drifted `files` list, express in devDependencies, or
// any TypeScript source that Node would refuse to run from node_modules.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FILES = ["bin", "src", "skills", "README.md", "CHANGELOG.md", "LICENSE", "SECURITY.md"];
const BINS = {
  "x402-buy": "bin/x402-buy.mjs",
  "x402-sell": "bin/x402-sell.mjs",
  "x402-install": "bin/x402-install.mjs",
};
const X402 = ["@x402/core", "@x402/evm", "@x402/express", "@x402/fetch", "@x402/mcp", "@x402/svm"];
const X402_VERSION = "2.32.0";
const RUNTIME = [...X402, "@modelcontextprotocol/sdk", "@scure/base", "@solana/kit", "@coinbase/cdp-sdk", "express", "viem", "zod"];
const DEV = ["@types/express", "@types/node", "typescript"];
const NO_SCRIPTS = ["preinstall", "install", "postinstall", "prepare", "prepack", "postpack"];
const NO_FIELDS = ["optionalDependencies", "bundleDependencies", "bundledDependencies"];
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const TS_SOURCE = /\.(ts|mts|cts)$/;
const TS_ROOTS = ["src", "bin", "tests"];

/** @type {string[]} */
const errors = [];
/** @type {Record<string, any>} */
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
/** @param {string[]} a */
const key = (a) => [...a].sort().join(",");
/** @param {Record<string, string>} o */
const pairs = (o) => key(Object.entries(o).map(([k, v]) => `${k}=${v}`));

if (pkg.type !== "module") errors.push(`type must be "module", got ${JSON.stringify(pkg.type)}`);
if (pkg.engines?.node !== ">=22.18.0") errors.push(`engines.node must be ">=22.18.0"`);
if (JSON.stringify(pkg.files) !== JSON.stringify(FILES)) {
  errors.push(`files must be exactly ${JSON.stringify(FILES)}, got ${JSON.stringify(pkg.files)}`);
}
if (pairs(pkg.bin ?? {}) !== pairs(BINS)) errors.push(`bin must be exactly ${JSON.stringify(BINS)}`);
for (const s of NO_SCRIPTS) {
  if (pkg.scripts?.[s] !== undefined) errors.push(`scripts.${s} is forbidden: no install- or build-time code`);
}
for (const f of NO_FIELDS) if (pkg[f] !== undefined) errors.push(`${f} is forbidden`);

/** @type {Record<string, string>} */
const run = pkg.dependencies ?? {};
/** @type {Record<string, string>} */
const dev = pkg.devDependencies ?? {};
if (key(Object.keys(run)) !== key(RUNTIME)) {
  errors.push(`dependencies must be exactly: ${RUNTIME.join(", ")}; got: ${Object.keys(run).join(", ") || "none"}`);
}
if (key(Object.keys(dev)) !== key(DEV)) {
  errors.push(`devDependencies must be exactly: ${DEV.join(", ")}; got: ${Object.keys(dev).join(", ") || "none"}`);
}
for (const name of ["express", "@x402/express"]) {
  if (name in dev) errors.push(`${name} is a runtime dependency and must not appear in devDependencies`);
}
for (const [name, v] of [...Object.entries(run), ...Object.entries(dev)]) {
  if (!EXACT.test(v)) errors.push(`${name}@${v} is not an exact pin (no ^, ~, ranges or tags)`);
}
for (const name of X402) {
  if (run[name] !== undefined && run[name] !== X402_VERSION) {
    errors.push(`${name} must be pinned at ${X402_VERSION}, got ${run[name]}`);
  }
}

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.name === "node_modules") return [];
    return e.isDirectory() ? walk(p) : [p];
  });
}
for (const f of TS_ROOTS.flatMap(walk)) {
  if (TS_SOURCE.test(f)) {
    errors.push(`${f.replace(/\\/g, "/")}: TypeScript source is not allowed (plain .js + JSDoc)`);
  }
}

if (errors.length) {
  for (const e of errors) console.error(`check-package: ${e}`);
  process.exitCode = 1;
} else {
  console.log("check-package: ok");
}
