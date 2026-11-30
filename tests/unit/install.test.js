// @ts-check
// Task 13: the installer is a copy of documentation, not code. It must put
// only SKILL.md and references/ in the agent's skills root, print every path,
// and remove only what it wrote.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { install, resolveSkillsRoot, uninstall } from "../../src/install.js";

const BIN = join(import.meta.dirname, "..", "..", "bin", "x402-install.mjs");
const SKILLS = ["x402-buy", "x402-sell"];
const FILES = [
  "x402-buy/SKILL.md",
  "x402-buy/references/networks.md",
  "x402-buy/references/security.md",
  "x402-sell/SKILL.md",
  "x402-sell/references/mcp-guide.md",
  "x402-sell/references/networks.md",
];

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "x402-install-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// Windows reports native separators and checks text out as CRLF. The installer
// writes files verbatim, so compare the tree shape and the text, not the
// checkout's platform formatting.
/** @param {string} p @returns {string} */
const rel = (p) => p.replace(/\\/g, "/");
/** @param {string} p @returns {string} */
const text = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/**
 * Set or clear one environment variable for a test, restoring it after.
 * @param {import("node:test").TestContext} t @param {string} name @param {string | undefined} value
 */
function withEnv(t, name, value) {
  const old = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  });
}

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/** @param {string[]} args @param {NodeJS.ProcessEnv} env @returns {Promise<{ code: number | null, out: string, err: string }>} */
function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

test("claude installs the two skill trees and nothing else", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const root = join(s.dir, ".claude", "skills");
  const written = await install("claude", s.dir);

  assert.equal(resolveSkillsRoot("claude", s.dir), root);
  assert.deepEqual(written.map((p) => rel(p.slice(root.length + 1))).sort(), FILES);
  assert.deepEqual(walk(root).map((p) => rel(p.slice(root.length + 1))).sort(), FILES);
  assert.deepEqual(readdirSync(root).sort(), SKILLS);
  for (const path of written) {
    assert.ok(path.startsWith(root), path);
    assert.ok(existsSync(path), path);
  }
  assert.equal(walk(s.dir).some((p) => /[\\/](src|bin)[\\/]/.test(p)), false);
});

test("the skill text tells an agent the rules and where the references are", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const root = join(s.dir, ".claude", "skills");
  await install("claude", s.dir);
  const buy = text(join(root, "x402-buy", "SKILL.md"));
  const sell = text(join(root, "x402-sell", "SKILL.md"));

  assert.match(buy, /^---\nname: x402-buy\ndescription: /);
  assert.match(buy, /\{baseDir\}\/references\/networks\.md/);
  assert.match(buy, /\{baseDir\}\/references\/security\.md/);
  assert.match(buy, /another x402-buy is running/);
  assert.match(buy, /nothing was signed/);
  assert.match(buy, /never edit .*policy\.json.*yourself/i);
  assert.match(buy, /type the amount/i);
  assert.match(buy, /payment outcome \*\*unknown\*\*/);
  assert.match(buy, /\| `4` \|/);
  assert.match(buy, /do \*\*not\*\* retry/);

  assert.match(sell, /^---\nname: x402-sell\ndescription: /);
  assert.match(sell, /\{baseDir\}\/references\/networks\.md/);
  assert.match(sell, /\{baseDir\}\/references\/mcp-guide\.md/);
  assert.match(sell, /x402-sell wrap/);
  assert.match(sell, /x402-sell mcp/);
});

test("a second install overwrites cleanly and leaves unrelated files alone", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const root = join(s.dir, ".claude", "skills");
  const first = await install("claude", s.dir);
  const skill = join(root, "x402-buy", "SKILL.md");
  writeFileSync(skill, "edited");
  mkdirSync(join(root, "x402-buy", "local"), { recursive: true });
  writeFileSync(join(root, "x402-buy", "local", "keep.txt"), "mine");

  const second = await install("claude", s.dir);
  assert.deepEqual(second, first);
  assert.match(text(skill), /^---\nname: x402-buy/);
  assert.equal(readFileSync(join(root, "x402-buy", "local", "keep.txt"), "utf8"), "mine");
});

test("uninstall removes only the files it wrote", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const root = join(s.dir, ".claude", "skills");
  await install("claude", s.dir);
  mkdirSync(join(root, "someone-else"), { recursive: true });
  writeFileSync(join(root, "someone-else", "SKILL.md"), "theirs");
  writeFileSync(join(root, "x402-buy", "notes.txt"), "mine");

  await uninstall("claude", s.dir);

  for (const rel of FILES) assert.equal(existsSync(join(root, rel)), false, rel);
  assert.equal(readFileSync(join(root, "someone-else", "SKILL.md"), "utf8"), "theirs");
  assert.equal(readFileSync(join(root, "x402-buy", "notes.txt"), "utf8"), "mine");
});

test("uninstall removes an otherwise empty skill directory", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const root = join(s.dir, ".claude", "skills");
  await install("claude", s.dir);
  await uninstall("claude", s.dir);
  assert.deepEqual(readdirSync(root), []);
});

test("an unknown agent is refused with the accepted names", () => {
  const s = scratch();
  try {
    for (const agent of ["cursor", "claud", ""]) {
      assert.throws(() => resolveSkillsRoot(agent, s.dir), /claude, openclaw, codex/);
    }
  } finally {
    s.cleanup();
  }
});

test("openclaw uses its state directory, or --dir personal", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  withEnv(t, "OPENCLAW_STATE_DIR", undefined);
  assert.equal(resolveSkillsRoot("openclaw", s.dir), join(s.dir, ".openclaw", "skills"));

  const state = join(s.dir, "state");
  withEnv(t, "OPENCLAW_STATE_DIR", state);
  assert.equal(resolveSkillsRoot("openclaw", s.dir), join(state, "skills"));
  assert.equal(resolveSkillsRoot("openclaw", s.dir, { dir: "personal" }), join(s.dir, ".agents", "skills"));

  const root = resolveSkillsRoot("openclaw", s.dir, { dir: "personal" });
  const written = await install("openclaw", s.dir, { dir: "personal" });
  assert.ok(written.every((p) => p.startsWith(root)));
});

test("codex uses CODEX_HOME, otherwise the personal skills directory", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  withEnv(t, "CODEX_HOME", undefined);
  assert.equal(resolveSkillsRoot("codex", s.dir), join(s.dir, ".agents", "skills"));

  const codex = join(s.dir, "codex-home");
  withEnv(t, "CODEX_HOME", codex);
  assert.equal(resolveSkillsRoot("codex", s.dir), join(codex, "skills"));
  const written = await install("codex", s.dir);
  assert.ok(written.every((p) => p.startsWith(join(codex, "skills"))));
});

test("cli prints every written path and can uninstall them", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const home = join(s.dir, "home");
  mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home };

  const done = await run(["--agent", "claude"], env);
  assert.equal(done.code, 0, done.err);
  const printed = done.out.trim().split("\n").filter(Boolean);
  assert.equal(printed.length, FILES.length);
  assert.deepEqual(printed.map((p) => rel(p.slice(join(home, ".claude", "skills").length + 1))).sort(), FILES);
  for (const path of printed) assert.ok(existsSync(path), path);

  const removed = await run(["--agent", "claude", "--uninstall"], env);
  assert.equal(removed.code, 0, removed.err);
  for (const rel of FILES) assert.equal(existsSync(join(home, ".claude", "skills", rel)), false, rel);
});

test("cli refuses an unknown agent instead of guessing a path", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const home = join(s.dir, "home");
  mkdirSync(home);
  const r = await run(["--agent", "cursor"], { ...process.env, HOME: home, USERPROFILE: home });
  assert.equal(r.code, 5);
  assert.match(r.err, /claude, openclaw, codex/);
  assert.equal(r.out, "");
  assert.equal(existsSync(join(home, ".cursor")), false);
});