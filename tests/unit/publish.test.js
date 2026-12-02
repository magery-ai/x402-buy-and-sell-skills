// @ts-check
// Task 14: the publish script is the only bridge from the private workshop to
// the public mirror. Its contract is the whitelist: the mirror may contain
// exactly these paths, private workshop paths are never copied, and a
// private-path reference inside a published file aborts before anything is
// written. This test runs the real script; it skips in the mirror, where the
// script (and the workshop it exports) does not exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const SCRIPT = join(ROOT, "scripts", "publish.sh");
const SKIP = existsSync(SCRIPT) ? false : "publish.sh is workshop-only";

const PRIVATE = /^(notes|requests|strategy)\/|^AGENTS\.md$|^scripts\/(gh-app-token\.mjs|publish\.sh)$|^\.superpowers\/|^assets\/README-final-draft\.md$/;
const ALLOWED =
  /^(bin|src|skills|tests|docs)\/|^assets\/(logo\.jpg|social-card\.jpg|demo-buy\.gif|demo-sell\.gif)$|^\.github\/workflows\/(ci|release)\.yml$|^\.gitignore$|^package(-lock)?\.json$|^tsconfig\.json$|^README\.md$|^CHANGELOG\.md$|^LICENSE$|^SECURITY\.md$|^scripts\/check-(size|package|install)\.mjs$/;

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "x402-publish-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * @param {string[]} args @param {Record<string, string | undefined>} [env]
 */
function run(args, env = {}) {
  return spawnSync("bash", [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

/**
 * A gitleaks stand-in that records its argv and exits clean. The real binary
 * is exercised by CI's dedicated gitleaks job; these tests check the gate is
 * wired, not the scanner itself.
 * @param {string} dir
 */
function fakeGitleaks(dir) {
  const bin = join(dir, "gitleaks");
  writeFileSync(bin, '#!/bin/sh\nprintf "%s\\n" "$*" > "$GITLEAKS_LOG"\nexit 0\n');
  chmodSync(bin, 0o755);
  return bin;
}

/**
 * Create a minimal source tree that satisfies the whitelist, so the leak
 * checks can be tested without touching the workshop.
 * @param {string} dir
 */
function fakeSource(dir) {
  /**
   * @type {Record<string, string>}
   */
  const files = {
    "package.json": '{ "name": "fake", "version": "0.0.0" }\n',
    "package-lock.json": "{}\n",
    "tsconfig.json": "{}\n",
    ".gitignore": "node_modules/\n",
    "README.md": "# fake\n",
    "CHANGELOG.md": "# fake changelog\n",
    LICENSE: "MIT\n",
    "SECURITY.md": "# security\n",
    ".github/workflows/ci.yml": "name: ci\n",
    ".github/workflows/release.yml": "name: release\n",
    "scripts/check-size.mjs": "",
    "scripts/check-package.mjs": "",
    "scripts/check-install.mjs": "",
    "bin/x402-buy.mjs": "",
    "src/fake.js": "",
    "skills/x402-buy/SKILL.md": "",
    "tests/fake.test.js": "",
    "docs/security.md": "safe\n",
    "assets/logo.jpg": "logo\n",
    "assets/social-card.jpg": "card\n",
    "assets/demo-buy.gif": "gif\n",
    "assets/demo-sell.gif": "gif\n",
    "assets/README-final-draft.md": "# private draft\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
}

test("the stale v0.1 demo assets are gone", () => {
  assert.equal(existsSync(join(ROOT, "assets", "demo.gif")), false, "assets/demo.gif still exists");
  assert.equal(existsSync(join(ROOT, "assets", "demo.cast")), false, "assets/demo.cast still exists");
});

test("a dry run lists exactly the public mirror whitelist and touches nothing", { skip: SKIP }, (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const dest = join(s.dir, "mirror");
  const log = join(s.dir, "gitleaks.log");
  const r = run(["--dry-run", "--dest", dest], {
    X402_GITLEAKS_BIN: fakeGitleaks(s.dir),
    GITLEAKS_LOG: log,
  });
  assert.equal(r.status, 0, r.stderr);

  const files = r.stdout.trim().split("\n").filter(Boolean);
  assert.ok(files.length > 0);
  assert.ok(files.includes("package.json"));
  assert.ok(files.includes("package-lock.json"));
  // tsc reads tsconfig.json; a mirror without it makes `npm run typecheck`
  // print its usage and fail, which is exactly how the first mirror CI broke.
  assert.ok(files.includes("tsconfig.json"));
  assert.ok(files.includes(".gitignore"));
  assert.ok(files.includes("README.md"));
  assert.ok(files.includes("CHANGELOG.md"));
  assert.ok(files.includes("LICENSE"));
  assert.ok(files.includes("SECURITY.md"));
  assert.ok(files.includes(".github/workflows/ci.yml"));
  assert.ok(files.includes(".github/workflows/release.yml"));
  assert.ok(files.includes("docs/security.md"));
  assert.ok(files.includes("bin/x402-buy.mjs"));
  assert.ok(files.includes("src/install.js"));
  assert.ok(files.includes("skills/x402-buy/SKILL.md"));
  assert.ok(files.includes("tests/unit/install.test.js"));
  assert.ok(files.includes("assets/logo.jpg"));
  assert.ok(files.includes("assets/social-card.jpg"));
  assert.ok(files.includes("assets/demo-buy.gif"));
  assert.ok(files.includes("assets/demo-sell.gif"));
  assert.equal(files.includes("assets/demo.gif"), false, "the stale v0.1 demo is never published");
  assert.equal(files.includes("assets/demo.cast"), false, "the stale v0.1 cast is never published");
  assert.equal(files.includes("assets/README-final-draft.md"), false, "the owner draft is never published");

  for (const f of files) {
    assert.match(f, ALLOWED, `outside the whitelist: ${f}`);
    assert.doesNotMatch(f, PRIVATE, `private path in the copy: ${f}`);
    assert.doesNotMatch(f, /\.(ts|mts|cts)$/, `TypeScript source in the mirror: ${f}`);
    assert.ok(existsSync(join(ROOT, f)), `listed path does not exist: ${f}`);
  }
  assert.deepEqual(
    files.filter((f) => f.startsWith("scripts/")).sort(),
    ["scripts/check-install.mjs", "scripts/check-package.mjs", "scripts/check-size.mjs"],
  );
  assert.deepEqual(files.filter((f) => f.startsWith(".github/")), [".github/workflows/ci.yml", ".github/workflows/release.yml"]);
  assert.match(readFileSync(log, "utf8"), /detect --source /);
  assert.equal(existsSync(dest), false, "a dry run must not create or touch the mirror");
});

test("private workshop paths are never copied even when present in the source", { skip: SKIP }, (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const src = join(s.dir, "src-tree");
  fakeSource(src);
  for (const rel of ["notes/specs/design.md", "requests/private.md", "strategy/notes.md", "AGENTS.md", "scripts/gh-app-token.mjs", "scripts/publish.sh", ".superpowers/ledger.md", "assets/README-final-draft.md"]) {
    mkdirSync(dirname(join(src, rel)), { recursive: true });
    writeFileSync(join(src, rel), "private\n");
  }

  const r = run(["--dry-run", "--dest", join(s.dir, "mirror")], {
    X402_PUBLISH_SRC: src,
    X402_PUBLISH_SKIP_GITLEAKS: "1",
  });
  assert.equal(r.status, 0, r.stderr);
  const files = r.stdout.trim().split("\n").filter(Boolean);
  assert.ok(files.includes("docs/security.md"));
  for (const f of files) assert.doesNotMatch(f, PRIVATE, `private path in the copy: ${f}`);
  assert.equal(files.some((f) => f === "AGENTS.md" || f.startsWith("notes/")), false);
  assert.equal(files.includes("assets/README-final-draft.md"), false);
});

test("a private-path reference inside a published file aborts the publish", { skip: SKIP }, (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const src = join(s.dir, "src-tree");
  fakeSource(src);
  writeFileSync(join(src, "docs/security.md"), "see notes/specs/2026-11-29-design.md for the threat model\n");

  const r = run(["--dry-run", "--dest", join(s.dir, "mirror")], {
    X402_PUBLISH_SRC: src,
    X402_PUBLISH_SKIP_GITLEAKS: "1",
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /private path reference/i);
  assert.match(r.stderr, /docs\/security\.md/);
});

test("a gitleaks finding aborts before the mirror is touched", { skip: SKIP }, (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const src = join(s.dir, "src-tree");
  fakeSource(src);
  const bin = join(s.dir, "gitleaks");
  writeFileSync(bin, '#!/bin/sh\necho "leak found" >&2\nexit 1\n');
  chmodSync(bin, 0o755);
  const dest = join(s.dir, "mirror");

  const r = run(["--dry-run", "--dest", dest], { X402_PUBLISH_SRC: src, X402_GITLEAKS_BIN: bin });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /gitleaks/);
  assert.equal(existsSync(dest), false);
});

test("--confirm refuses a destination that is not a git repository", { skip: SKIP }, (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const src = join(s.dir, "src-tree");
  fakeSource(src);
  const dest = join(s.dir, "not-a-repo");
  mkdirSync(dest);

  const r = run(["--confirm", "--dest", dest], { X402_PUBLISH_SRC: src, X402_PUBLISH_SKIP_GITLEAKS: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a git repository/);
});

test("--dry-run and --confirm are mutually exclusive", { skip: SKIP }, () => {
  const r = run(["--dry-run", "--confirm"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /mutually exclusive/);
});