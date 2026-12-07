// @ts-check
// Task 9: the command surface, exercised the way an agent uses it — a spawned
// process with X402_HOME set and exit codes as the contract.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeHome } from "../helpers/tmp-home.js";
import { CAIP2, PAY_TO, accept, offer, paid, startMockSeller } from "../helpers/mock-seller.js";
import { appendRow, dayTotals, readRows } from "../../src/shared/ledger.js";
import { POLICY_FILE, policyToJson } from "../../src/shared/policy.js";
import { parseUsdc } from "../../src/shared/amount.js";
import { initWallet } from "../../src/buy/wallet.js";

const BIN = join(import.meta.dirname, "..", "..", "bin", "x402-buy.mjs");
const EVM_KEY = `0x${"11".repeat(32)}`;
/** The profile these CLI tests drive: the mock seller speaks Base Sepolia. */
/** @param {string} x @returns {string} */
const testnet = (x) => join(x, "testnet");

// `--force` rewrites the read-only policy and key files, which relies on POSIX
// rename semantics. Windows has no equivalent read-only mode; docs/security.md
// documents the modes as advisory there and ACL enforcement is a 0.2 task.
// Skip instead of accepting a weaker result.
const POSIX_MODES =
  process.platform === "win32" && "rewriting read-only key and policy files needs POSIX rename semantics; ACL enforcement is not implemented";
const ADDRESS = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A"; // privateKeyToAccount(EVM_KEY)

/**
 * @param {string[]} args
 * @param {{ home?: string, input?: string, env?: Record<string, string> }} [opts]
 * @returns {Promise<{ code: number | null, out: string, err: string }>}
 */
function run(args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, X402_HOME: opts.home ?? join(tmpdir(), "x402-cli-unset"), ...opts.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(opts.input ?? "");
  });
}

/**
 * A home with the EVM key imported and an opened policy; `allow` is empty until
 * `open()` pins a seller.
 * @param {{ maxPerRequest?: string, dailyBudget?: string, dailyCount?: number, confirmAbove?: string }} [over]
 */
async function walletHome(over = {}) {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  await initWallet(x, { import: true, input: EVM_KEY, networks: ["base-sepolia"] });
  /** @type {import("../../src/shared/types.js").Policy} */
  const p = {
    maxPerRequest: parseUsdc(over.maxPerRequest ?? "0.05"),
    dailyBudget: parseUsdc(over.dailyBudget ?? "1.00"),
    dailyCount: over.dailyCount ?? 20,
    confirmAbove: parseUsdc(over.confirmAbove ?? "0.02"),
    allow: [],
  };
  const write = () => {
    chmodSync(join(testnet(x), POLICY_FILE), 0o600);
    writeFileSync(join(testnet(x), POLICY_FILE), policyToJson(p));
  };
  write();
  return {
    x,
    cleanup,
    /** @param {string} host @param {string} [payTo] */
    open: (host, payTo) => {
      p.allow = [payTo === undefined ? { host } : { host, payTo }];
      write();
    },
  };
}

let seq = 0;
/** @param {Partial<import("../../src/shared/types.js").LedgerRow>} [over] @returns {import("../../src/shared/types.js").LedgerRow} */
function row(over = {}) {
  seq += 1;
  return {
    ts: new Date().toISOString(),
    host: "seller.test",
    url: "https://seller.test/x",
    path: "/x",
    method: "GET",
    bodyHash: `sha256:${"0".repeat(64)}`,
    amount: "0.010000",
    asset: "USDC",
    network: CAIP2,
    payTo: PAY_TO,
    status: "settled",
    requestId: `sha256:${String(seq).padStart(64, "0")}`,
    ...over,
  };
}

/** @param {Record<string, string>} [over] */
const ask = (over = {}) => ({ status: 402, required: offer([accept(over)]) });

test("--help exits 0 in a home that does not exist", async () => {
  const { home, cleanup } = await makeHome();
  const missing = join(home, "x402");
  const r = await run(["--help"], { home: missing });
  assert.equal(r.code, 0);
  assert.match(r.out, /Usage: x402-buy/);
  assert.equal(existsSync(missing), false);
  await cleanup();
});

test("a legacy home exits 5 on every command but --help, creating nothing", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  mkdirSync(x, { recursive: true });
  writeFileSync(join(x, "policy.json"), "{}");

  const commands = [
    ["status"],
    ["pay", "http://127.0.0.1:1/x"],
    ["receipts"],
    ["init"],
    ["resolve", `sha256:${"f".repeat(64)}`, "settled"],
  ];
  for (const args of commands) {
    const r = await run(args, { home: x });
    assert.equal(r.code, 5, `${args[0]} exited ${r.code}: ${r.err}`);
    assert.match(r.err, /policy\.json/, args[0]);
    assert.match(r.err, /testnet\//, args[0]);
    assert.equal(existsSync(join(x, "testnet")), false, args[0]);
  }

  const help = await run(["--help"], { home: x });
  assert.equal(help.code, 0);
  assert.match(help.out, /Usage: x402-buy/);
  await cleanup();
});

test("pay defaults to mainnet and names the missing mainnet policy", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  await initWallet(x, { networks: ["base-sepolia"] });
  rmSync(join(x, "mainnet", POLICY_FILE));

  const r = await run(["pay", "http://127.0.0.1:1/x"], { home: x });
  assert.equal(r.code, 5);
  assert.match(r.err, /mainnet/);
  assert.match(r.err, /x402-buy init/);
  await cleanup();
});

test("pay with no policy is exit 5 and names init", async () => {
  const { home, cleanup } = await makeHome();
  const missing = join(home, "x402");
  const r = await run(["pay", "http://127.0.0.1:1/x"], { home: missing });
  assert.equal(r.code, 5);
  assert.match(r.err, /x402-buy init/);
  await cleanup();
});

test("init prints an address, and status never prints the key", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  const init = await run(["init"], { home: x });
  assert.equal(init.code, 0);
  assert.match(init.out, /0x[0-9a-fA-F]{40}/);
  assert.match(init.out, /policy/);

  const status = await run(["status"], { home: x });
  assert.equal(status.code, 0);
  assert.match(status.out, /0x[0-9a-fA-F]{40}/);

  const key = readFileSync(join(x, "keys", "evm.key"), "utf8").trim().replace(/^0x/, "");
  assert.equal(key.length, 64);
  assert.equal(status.out.toLowerCase().includes(key.toLowerCase()), false);
  assert.equal(init.out.toLowerCase().includes(key.toLowerCase()), false);
  await cleanup();
});

test("status shows both profiles and which one is the default", async () => {
  const { x, cleanup } = await walletHome({ maxPerRequest: "0.05" });
  const r = await run(["status"], { home: x });
  assert.equal(r.code, 0);
  assert.match(r.out, /default: mainnet/);
  assert.match(r.out, /mainnet: maxPerRequest 0\.000000 USDC/);
  assert.match(r.out, /testnet: maxPerRequest 0\.050000 USDC/);
  await cleanup();
});

test("after moving v0.1 state into testnet/, init adds mainnet and keeps testnet", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  await initWallet(x, { import: true, input: EVM_KEY, networks: ["base-sepolia"] });

  // What the documented manual fix leaves behind: the moved testnet policy is
  // the human's, the mainnet policy has not been created yet.
  chmodSync(join(testnet(x), POLICY_FILE), 0o600);
  writeFileSync(
    join(testnet(x), POLICY_FILE),
    JSON.stringify({ maxPerRequest: "0.10", dailyBudget: "1.00", dailyCount: 10, confirmAbove: "0.00", allow: ["api.example.com"] }),
  );
  rmSync(join(x, "mainnet", POLICY_FILE));

  const r = await run(["init"], { home: x });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /mainnet: .*\(closed/);
  assert.match(r.out, /testnet: .*kept/);
  assert.match(readFileSync(join(testnet(x), POLICY_FILE), "utf8"), /0\.10/);
  await cleanup();
});

test("init --import --key-file derives the address and echoes no key", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  const keyFile = join(home, "key.txt");
  writeFileSync(keyFile, `${EVM_KEY}\n`, { mode: 0o600 });

  const r = await run(["init", "--import", "--key-file", keyFile], { home: x });
  assert.equal(r.code, 0);
  assert.match(r.out, new RegExp(ADDRESS, "i"));
  assert.equal(r.out.toLowerCase().includes(EVM_KEY.slice(2)), false);
  await cleanup();
});

test("init reads an imported key from stdin", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  const r = await run(["init", "--import"], { home: x, input: `${EVM_KEY}\n` });
  assert.equal(r.code, 0);
  assert.match(r.out, new RegExp(ADDRESS, "i"));
  await cleanup();
});

test("init --profile is documented and an unknown profile is a usage error", async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  try {
    const help = await run(["--help"], { home: x });
    assert.equal(help.code, 0);
    assert.match(help.out, /--profile mainnet\|testnet/);
    const bad = await run(["init", "--profile", "devnet"], { home: x });
    assert.equal(bad.code, 5);
    assert.match(bad.err, /unknown profile/);
  } finally {
    await cleanup();
  }
});

test("init --force prints the backup it wrote", { skip: POSIX_MODES }, async () => {
  const { home, cleanup } = await makeHome();
  const x = join(home, "x402");
  assert.equal((await run(["init"], { home: x })).code, 0);
  const again = await run(["init", "--force"], { home: x });
  assert.equal(again.code, 0);
  const match = again.out.match(/backup: (\S+)/);
  assert.ok(match, again.out);
  assert.equal(existsSync(match[1]), true);
  await cleanup();
});

test("pay on a host outside the allowlist is exit 2", async (t) => {
  const seller = await startMockSeller();
  const { x, cleanup } = await walletHome();
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const r = await run(["pay", `${seller.url}/paid`, "--testnet"], { home: x });
  assert.equal(r.code, 2);
  assert.match(r.err, /allowlist/);
  assert.equal(seller.requests.length, 1);
  assert.equal(readRows(testnet(x))[0].status, "denied");
});

test("pay above confirmAbove with no TTY is exit 3, nothing signed", async (t) => {
  const seller = await startMockSeller({ responses: [ask({ amount: "30000" }), ask({ amount: "30000" })] });
  const { x, cleanup, open } = await walletHome({ maxPerRequest: "0.05", confirmAbove: "0.02" });
  open(new URL(seller.url).host, PAY_TO);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const r = await run(["pay", `${seller.url}/paid`, "--testnet"], { home: x });
  assert.equal(r.code, 3);
  assert.match(r.err, /approval/);
  assert.equal(seller.requests.length, 2);
  assert.equal(seller.requests.some((q) => q.headers["payment-signature"] !== undefined), false);
  assert.equal(readRows(testnet(x))[0].status, "aborted");
});

test("pay prints the body, forwards method, data and headers, and exits 0", async (t) => {
  const seller = await startMockSeller();
  const { x, cleanup, open } = await walletHome();
  open(new URL(seller.url).host, PAY_TO);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const r = await run(
    ["pay", `${seller.url}/paid`, "--testnet", "--method", "POST", "--data", '{"q":1}', "--header", "X-Api-Key: k"],
    { home: x },
  );
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), '{"ok":true}');
  const [first] = seller.requests;
  assert.equal(first.method, "POST");
  assert.equal(first.body, '{"q":1}');
  assert.equal(first.headers["x-api-key"], "k");
  assert.equal(readRows(testnet(x))[0].status, "settled");
});

test("pay --data - reads the body from stdin", async (t) => {
  const seller = await startMockSeller();
  const { x, cleanup, open } = await walletHome();
  open(new URL(seller.url).host, PAY_TO);
  t.after(() => Promise.all([seller.close(), cleanup()]));

  const r = await run(["pay", `${seller.url}/paid`, "--testnet", "--method", "POST", "--data", "-"], { home: x, input: "from stdin" });
  assert.equal(r.code, 0);
  assert.equal(seller.requests[0].body, "from stdin");
});

test("receipts on an empty ledger prints no receipts and exits 0", async () => {
  const { x, cleanup } = await walletHome();
  const r = await run(["receipts"], { home: x });
  assert.equal(r.code, 0);
  assert.match(r.out, /no receipts/);
  await cleanup();
});

test("receipts defaults to mainnet and --testnet reads the testnet ledger", async () => {
  const { x, cleanup } = await walletHome();
  appendRow(testnet(x), row({ status: "denied", amount: "0.000000", requestId: `sha256:${"a".repeat(64)}` }));
  appendRow(testnet(x), row({ amount: "0.020000", requestId: `sha256:${"b".repeat(64)}` }));

  const mainnetOnly = await run(["receipts"], { home: x });
  assert.equal(mainnetOnly.code, 0);
  assert.match(mainnetOnly.out, /no receipts/);

  const all = await run(["receipts", "--testnet"], { home: x });
  assert.equal(all.code, 0);
  assert.match(all.out, /denied/);
  assert.match(all.out, /settled/);
  const one = await run(["receipts", "--testnet", "--limit", "1"], { home: x });
  assert.equal(one.code, 0);
  assert.equal(one.out.includes("denied"), false);
  assert.match(one.out, /settled/);
  await cleanup();
});

test("LockBusy is exit 5, says another x402-buy is running, and writes nothing", async () => {
  const { x, cleanup } = await walletHome();
  mkdirSync(x, { recursive: true });
  writeFileSync(join(testnet(x), "lock"), JSON.stringify({ pid: process.pid, host: "test", token: "held" }), { mode: 0o600 });

  const r = await run(["pay", "http://127.0.0.1:1/x", "--testnet"], { home: x, env: { X402_LOCK_WAIT_MS: "150" } });
  assert.equal(r.code, 5);
  assert.match(r.err, /another x402-buy is running/);
  assert.equal(existsSync(join(testnet(x), "ledger.jsonl")), false);
  await cleanup();
});

test("resolve finds an unresolved id in another profile without a flag", async () => {
  const { x, cleanup } = await walletHome();
  const unknown = row({ status: "unknown", amount: "0.010000" });
  appendRow(join(x, "mainnet"), unknown);

  const r = await run(["resolve", unknown.requestId, "settled"], { home: x });
  assert.equal(r.code, 0, r.err);
  const rows = readRows(join(x, "mainnet"));
  assert.equal(rows.filter((row) => row.status === "resolved-settled").length, 1);
  await cleanup();
});

test("resolve refuses an id that is unresolved in both profiles", async () => {
  const { x, cleanup } = await walletHome();
  const id = `sha256:${"c".repeat(64)}`;
  appendRow(join(x, "mainnet"), row({ status: "unknown", requestId: id }));
  appendRow(testnet(x), row({ status: "unknown", requestId: id }));

  const r = await run(["resolve", id, "settled"], { home: x });
  assert.equal(r.code, 5);
  assert.match(r.err, /--testnet/);
  for (const dir of [join(x, "mainnet"), testnet(x)]) {
    assert.equal(readRows(dir).filter((row) => row.status.startsWith("resolved")).length, 0);
  }
  await cleanup();
});

test("resolve on an unknown id is exit 5", async () => {
  const { x, cleanup } = await walletHome();
  const r = await run(["resolve", `sha256:${"f".repeat(64)}`, "settled"], { home: x });
  assert.equal(r.code, 5);
  assert.match(r.err, /no unresolved payment/);
  await cleanup();
});

test("resolve refuses a denied-only id and appends nothing", async () => {
  const { x, cleanup } = await walletHome();
  const denied = row({ status: "denied", amount: "0.000000" });
  appendRow(testnet(x), denied);

  const r = await run(["resolve", denied.requestId, "settled"], { home: x });
  assert.equal(r.code, 5);
  assert.equal(readRows(testnet(x)).length, 1);
  await cleanup();
});

test("resolve failed before validBefore is exit 5 and names the time", async () => {
  const { x, cleanup } = await walletHome();
  const validBefore = new Date(Date.now() + 60_000).toISOString();
  const unknown = row({ status: "unknown", validBefore });
  appendRow(testnet(x), unknown);

  const r = await run(["resolve", unknown.requestId, "failed"], { home: x });
  assert.equal(r.code, 5);
  assert.match(r.err, new RegExp(validBefore.replace(/[.]/g, "\\.")));
  assert.equal(readRows(testnet(x)).length, 1);
  await cleanup();
});

test("two concurrent resolves append one resolution and count the spend once", async () => {
  const { x, cleanup } = await walletHome();
  const unknown = row({ status: "unknown", amount: "0.010000" });
  appendRow(testnet(x), unknown);

  const args = ["resolve", unknown.requestId, "settled"];
  const [a, b] = await Promise.all([
    run(args, { home: x, env: { X402_LOCK_WAIT_MS: "4000" } }),
    run(args, { home: x, env: { X402_LOCK_WAIT_MS: "4000" } }),
  ]);

  assert.deepEqual([a.code, b.code].sort(), [0, 5]);
  const rows = readRows(testnet(x));
  assert.equal(rows.filter((r) => r.status === "resolved-settled").length, 1);
  const totals = dayTotals(rows, new Date());
  assert.equal(totals.spent, parseUsdc("0.010000"));
  assert.equal(totals.count, 1);
  await cleanup();
});

test("an unknown option is exit 5 with usage", async () => {
  const { home, cleanup } = await makeHome();
  const r = await run(["status", "--nope"], { home: join(home, "x402") });
  assert.equal(r.code, 5);
  assert.match(r.err, /unknown option --nope/);
  await cleanup();
});