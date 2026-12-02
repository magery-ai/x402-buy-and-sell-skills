#!/usr/bin/env node
// Pack-install gate. Packs the tarball, installs it into clean
// temp dirs (local, as npx does, and --global --prefix, as npm i -g does) and runs every
// bin with --help from the installed copy. Regression test for
// ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING: a bin that needs anything Node will not run
// straight from node_modules fails here, not on a user's machine.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BINS = ["x402-buy", "x402-sell", "x402-install"];
const SHIPPED = /^(bin\/|src\/|skills\/|package\.json$|README\.md$|CHANGELOG\.md$|LICENSE$|SECURITY\.md$)/;
const WIN = process.platform === "win32";
const root = fileURLToPath(new URL("..", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "x402-pack-"));

/**
 * On Windows, npm and .cmd shims need a shell, so quote anything with spaces.
 * @param {string} cmd @param {string[]} args @param {string} cwd
 */
function run(cmd, args, cwd) {
  const q = (/** @type {string} */ s) => (WIN && /[\s"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const r = spawnSync(q(cmd), args.map(q), { cwd, encoding: "utf8", shell: WIN, timeout: 600_000 });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** @param {string} msg @returns {never} */
function die(msg) {
  throw new Error(msg);
}

/** @returns {string} absolute path of the packed tarball */
function pack() {
  const dest = join(work, "pack");
  mkdirSync(dest);
  const r = run("npm", ["pack", "--json", "--pack-destination", dest], root);
  if (r.status !== 0) die(`npm pack failed:\n${r.stderr}`);
  /** @type {{ filename: string, files: { path: string }[] }[]} */
  const out = JSON.parse(r.stdout);
  const [{ filename, files }] = out;
  const paths = files.map((f) => f.path.replace(/\\/g, "/"));
  const stray = paths.filter((p) => !SHIPPED.test(p) || /\.(ts|mts|cts)$/.test(p));
  if (stray.length) die(`tarball ships files outside the allowed set:\n  ${stray.join("\n  ")}`);
  for (const b of BINS) if (!paths.includes(`bin/${b}.mjs`)) die(`tarball is missing bin/${b}.mjs`);
  console.log(`packed ${filename} (${paths.length} files)`);
  return join(dest, filename);
}

/** @param {string} tarball @returns {string} directory holding the bin shims */
function installLocal(tarball) {
  const app = join(work, "local");
  mkdirSync(app);
  const probe = { name: "pack-install-probe", version: "0.0.0", private: true };
  writeFileSync(join(app, "package.json"), JSON.stringify(probe));
  const r = run("npm", ["install", "--no-audit", "--no-fund", tarball], app);
  if (r.status !== 0) die(`npm install (local) failed:\n${r.stderr}`);
  return join(app, "node_modules", ".bin");
}

/** @param {string} tarball @returns {string} directory holding the bin shims */
function installGlobal(tarball) {
  const prefix = join(work, "global");
  const r = run("npm", ["install", "--global", "--prefix", prefix, "--no-audit", "--no-fund", tarball], work);
  if (r.status !== 0) die(`npm install --global failed:\n${r.stderr}`);
  return WIN ? prefix : join(prefix, "bin");
}

/** @param {string} label @param {string} binDir */
function checkBins(label, binDir) {
  for (const b of BINS) {
    const shim = join(binDir, WIN ? `${b}.cmd` : b);
    if (!existsSync(shim)) die(`${label}: ${shim} was not created`);
    const r = run(shim, ["--help"], work);
    if (r.status !== 0) die(`${label}: ${b} --help exited ${r.status}\n${r.stderr}`);
    if (!r.stdout.includes(`Usage: ${b}`)) die(`${label}: ${b} --help printed no usage line`);
    console.log(`ok  ${label}  ${b} --help`);
  }
}

let code = 0;
try {
  const tarball = pack();
  checkBins("local ", installLocal(tarball));
  checkBins("global", installGlobal(tarball));
} catch (e) {
  console.error(`check-install: ${e instanceof Error ? e.message : String(e)}`);
  code = 1;
} finally {
  if (process.argv.includes("--keep")) console.log(`kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
process.exitCode = code;
