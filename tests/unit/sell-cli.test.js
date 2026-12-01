// @ts-check
// Task 10: the sell command surface as an agent sees it — a spawned process
// whose exit code and generated files are the contract.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BIN = join(import.meta.dirname, "..", "..", "bin", "x402-sell.mjs");
const PAY_TO = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "x402-sell-cli-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {Record<string, string>} [env]
 * @returns {Promise<{ code: number | null, out: string, err: string }>}
 */
function run(args, cwd, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

/** @param {string[]} [over] */
const wrapArgs = (over = []) => ["wrap", "--price", "0.001", "--pay-to", PAY_TO, "--network", "base-sepolia", ...over];

test("--help exits 0 without a config on disk", async () => {
  const s = scratch();
  try {
    const r = await run(["--help"], s.dir);
    assert.equal(r.code, 0);
    assert.match(r.out, /^Usage: x402-sell/);
    assert.equal(r.err, "");
  } finally {
    s.cleanup();
  }
});

test("wrap needs exactly one target", async () => {
  const s = scratch();
  try {
    const both = await run(wrapArgs(["--target-url", "http://127.0.0.1:8000", "--target-cmd", '["python3"]']), s.dir);
    assert.equal(both.code, 5);
    assert.match(both.err, /exactly one/);
    const neither = await run(wrapArgs(), s.dir);
    assert.equal(neither.code, 5);
    assert.match(neither.err, /exactly one/);
  } finally {
    s.cleanup();
  }
});

test("a public target needs the consent flag, and the flag is recorded", async () => {
  const s = scratch();
  try {
    const denied = await run(wrapArgs(["--target-url", "https://api.example.com/v1"]), s.dir);
    assert.equal(denied.code, 5);
    assert.match(denied.err, /allow-public-target/);

    const allowed = await run(
      wrapArgs(["--target-url", "https://api.example.com/v1", "--allow-public-target"]),
      s.dir,
    );
    assert.equal(allowed.code, 0, allowed.err);
    const c = JSON.parse(readFileSync(join(s.dir, "paid-api", "x402.sell.json"), "utf8"));
    assert.equal(c.target.allowPublic, true);
  } finally {
    s.cleanup();
  }
});

test("--target-cmd is JSON argv, never shell-split", async () => {
  const s = scratch();
  try {
    const r = await run(
      wrapArgs(["--target-cmd", '["python3","a b.py",";rm -rf /"]']),
      s.dir,
    );
    assert.equal(r.code, 0, r.err);
    const c = JSON.parse(readFileSync(join(s.dir, "paid-api", "x402.sell.json"), "utf8"));
    assert.deepEqual(c.target.argv, ["python3", "a b.py", ";rm -rf /"]);
  } finally {
    s.cleanup();
  }
});

test("--out defaults to ./paid-api", async () => {
  const s = scratch();
  try {
    const r = await run(wrapArgs(["--target-url", "http://127.0.0.1:8000"]), s.dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(existsSync(join(s.dir, "paid-api", "server.js")), true);
  } finally {
    s.cleanup();
  }
});

test("a non-empty --out is refused", async () => {
  const s = scratch();
  try {
    const out = join(s.dir, "taken");
    mkdirSync(out);
    writeFileSync(join(out, "keep.txt"), "mine");
    const r = await run(wrapArgs(["--target-url", "http://127.0.0.1:8000", "--out", out]), s.dir);
    assert.equal(r.code, 5);
    assert.match(r.err, /not empty/);
  } finally {
    s.cleanup();
  }
});

test("an invalid payTo exits 5 and writes nothing", async () => {
  const s = scratch();
  try {
    const r = await run(
      ["wrap", "--price", "0.001", "--pay-to", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD", "--network", "base-sepolia", "--target-url", "http://127.0.0.1:8000"],
      s.dir,
    );
    assert.equal(r.code, 5);
    assert.match(r.err, /checksum/);
    assert.equal(existsSync(join(s.dir, "paid-api")), false);
  } finally {
    s.cleanup();
  }
});

test("run names a missing config path and exits 5", async () => {
  const s = scratch();
  try {
    const r = await run(["run", "--config", "missing.json"], s.dir);
    assert.equal(r.code, 5);
    assert.match(r.err, /missing\.json/);
  } finally {
    s.cleanup();
  }
});

test("mainnet wrap without a human is exit 3 and writes nothing", async () => {
  const s = scratch();
  try {
    const r = await run(wrapArgs(["--network", "base", "--target-url", "http://127.0.0.1:8000"]), s.dir, {
      X402_FACILITATOR_URL: "http://127.0.0.1:1",
    });
    assert.equal(r.code, 3);
    assert.match(r.err, /--accept-real-money/);
    assert.equal(existsSync(join(s.dir, "paid-api")), false);
  } finally {
    s.cleanup();
  }
});

test("--accept-real-money is the non-interactive mainnet path", async () => {
  const s = scratch();
  try {
    const r = await run(
      wrapArgs(["--network", "base", "--target-url", "http://127.0.0.1:8000", "--accept-real-money"]),
      s.dir,
      { X402_FACILITATOR_URL: "http://127.0.0.1:1" },
    );
    assert.equal(r.code, 0, r.err);
    assert.equal(existsSync(join(s.dir, "paid-api", "x402.sell.json")), true);
  } finally {
    s.cleanup();
  }
});

test("--accept-real-money is a usage error on testnet", async () => {
  const s = scratch();
  try {
    const r = await run(wrapArgs(["--target-url", "http://127.0.0.1:8000", "--accept-real-money"]), s.dir);
    assert.equal(r.code, 5);
    assert.match(r.err, /accept-real-money.*mainnet|mainnet.*accept-real-money/i);
    assert.equal(existsSync(join(s.dir, "paid-api")), false);
  } finally {
    s.cleanup();
  }
});

test("--accept-real-money needs explicit --price and --pay-to", async () => {
  for (const missing of ["--price", "--pay-to"]) {
    const s = scratch();
    try {
      const args = ["wrap", "--target-url", "http://127.0.0.1:8000", "--network", "base", "--accept-real-money"];
      if (missing !== "--price") args.push("--price", "0.001");
      if (missing !== "--pay-to") args.push("--pay-to", PAY_TO);
      const r = await run(args, s.dir, { X402_FACILITATOR_URL: "http://127.0.0.1:1" });
      assert.equal(r.code, 5, `${missing} missing`);
      assert.match(r.err, new RegExp(missing));
      assert.equal(existsSync(join(s.dir, "paid-api")), false);
    } finally {
      s.cleanup();
    }
  }
});

test("an unknown command fails loudly", async () => {
  const s = scratch();
  try {
    const r = await run(["frobnicate"], s.dir);
    assert.equal(r.code, 5);
    assert.match(r.err, /not implemented/);
  } finally {
    s.cleanup();
  }
});