// @ts-check
// Task 11: the seller server as a buyer and an attacker see it — a spawned
// process on an ephemeral port, a stub facilitator, a mock upstream, and a
// command target. The checks are the §7.2 promises: one advertised price, no
// header or environment leak, an SSRF-safe join, bounded child output, and a
// timeout that kills the process group.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer, request } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { freemem, tmpdir } from "node:os";
import { join } from "node:path";
import { wrap } from "../../src/sell/wrap.js";
import { SELL_NETWORKS } from "../../src/sell/networks.js";

const BIN = join(import.meta.dirname, "..", "..", "bin", "x402-sell.mjs");
const PAY_TO = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const CAIP2 = "eip155:84532";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const BASE_CAIP2 = "eip155:8453";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WIN = process.platform === "win32";

/**
 * The 1 MiB flood and the 40 s timeout are the two checks that need real
 * headroom. A small review sandbox can be killed before the assertion; CI
 * runners have more memory and run both. Skip only on measured headroom,
 * never on the test runner being outside CI.
 * @returns {false | string}
 */
function heavySkip() {
  let available = freemem();
  if (process.platform === "linux") {
    const m = /MemAvailable:\s+(\d+) kB/.exec(readFileSync("/proc/meminfo", "utf8"));
    if (m !== null) available = Number(m[1]) * 1024;
  }
  const constrained = process.constrainedMemory?.() ?? 0;
  if (constrained > 0 && constrained < available) available = constrained;
  return available < 2 * 1024 ** 3 ? "available memory below 2 GiB; CI runs this check" : false;
}
const HEAVY = heavySkip();

const ALLOWED_ENV = ["HOME", "LANG", "PATH", "TZ"];

/**
 * What the OS itself adds when a process is started with only ALLOWED_ENV.
 * @returns {Set<string>} key names the platform injects on its own
 */
function platformEnvBaseline() {
  const probe = spawnSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(Object.keys(process.env)))"], {
    env: { HOME: process.env.HOME ?? "", LANG: process.env.LANG ?? "", PATH: process.env.PATH ?? "", TZ: process.env.TZ ?? "" },
    encoding: "utf8",
  });
  return new Set(JSON.parse(probe.stdout));
}

/** @returns {{ dir: string, cleanup: () => void }} */
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "x402-sell-it-"));
  // Windows releases a dead process's handles a moment later, so a single
  // rmSync can lose to EBUSY on the directory that child just left.
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

/**
 * Kill a spawned server and wait for the exit. Its cwd lives in the scratch
 * directory, and Windows will not delete a directory a live process holds.
 * @param {import("node:child_process").ChildProcess} child
 */
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill("SIGKILL");
  });
}

/** @param {import("node:http").IncomingMessage} req @returns {Promise<Buffer>} */
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * @param {import("node:http").RequestListener} handler
 * @returns {Promise<{ port: number, url: string, close: () => Promise<void> }>}
 */
async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve(undefined));
      }),
  };
}

/** The two facilitator calls the middleware makes, answered without a chain. @param {"base-sepolia"|"base"} [network] */
async function startFacilitator(network = "base-sepolia") {
  const caip2 = SELL_NETWORKS[network].caip2;
  /** @type {{ path: string, body: string }[]} */
  const calls = [];
  const h = await listen(async (req, res) => {
    const body = (await readBody(req)).toString("utf8");
    calls.push({ path: req.url ?? "", body });
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/supported") {
      res.end(JSON.stringify({ kinds: [{ x402Version: 2, scheme: "exact", network: caip2 }], extensions: [], signers: {} }));
    } else if (req.url === "/verify") {
      res.end(JSON.stringify({ isValid: true, payer: PAY_TO }));
    } else if (req.url === "/settle") {
      res.end(JSON.stringify({ success: true, transaction: "0xsettled", network: caip2 }));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  return { ...h, calls };
}

/** An upstream that records the request and echoes what it saw. */
async function startUpstream() {
  /** @type {{ method: string, url: string, headers: import("node:http").IncomingHttpHeaders, body: Buffer }[]} */
  const requests = [];
  const h = await listen(async (req, res) => {
    const body = await readBody(req);
    requests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ method: req.method, path: req.url, headers: req.headers }));
  });
  return { ...h, requests };
}

/**
 * @param {number} port
 * @param {string} path raw request target, so // and \ reach the server intact
 * @param {{ method?: string, headers?: import("node:http").OutgoingHttpHeaders, body?: string }} [opts]
 * @returns {Promise<{ status: number, headers: import("node:http").IncomingHttpHeaders, body: Buffer }>}
 */
function httpRequest(port, path, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: opts.headers ?? {} },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {() => string} stderr
 * @returns {Promise<number>}
 */
function waitForPort(child, stderr) {
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`sell server did not start\nstdout: ${out}\nstderr: ${stderr()}`)), 15_000);
    child.stdout?.setEncoding("utf8").on("data", (d) => {
      out += d;
      const m = /listening on http:\/\/[^:\s]+:(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.on("exit", (code) => {
      if (!/listening on /.test(out)) {
        clearTimeout(timer);
        reject(new Error(`sell server exited ${code}\nstdout: ${out}\nstderr: ${stderr()}`));
      }
    });
  });
}

/**
 * Wrap a project, start the CLI against it, and return its ephemeral port.
 * @param {import("node:test").TestContext} t
 * @param {{
 *   target: import("../../src/sell/config.js").SellConfig["target"],
 *   network?: "base-sepolia" | "base",
 *   payTo?: string,
 *   env?: Record<string, string>
 * }} opts
 */
async function startSell(t, opts) {
  const network = opts.network ?? "base-sepolia";
  const s = scratch();
  const api = join(s.dir, "paid-api");
  const facilitator = await startFacilitator(network);
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let child;
  t.after(async () => {
    if (child !== undefined) await stopChild(child);
    await facilitator.close();
    s.cleanup();
  });

  // A mainnet wrap resolves the facilitator before it writes, so the fake URL
  // must be visible at wrap time as well as at start.
  const saved = process.env.X402_FACILITATOR_URL;
  process.env.X402_FACILITATOR_URL = facilitator.url;
  try {
    await wrap({
      target: opts.target,
      price: "0.001",
      payTo: opts.payTo ?? PAY_TO,
      network,
      out: api,
      // Task 4: a mainnet wrap needs real-money consent; the fake facilitator
      // keeps this case about the network, not about CDP.
      acceptRealMoney: network === "base",
    });
  } finally {
    if (saved === undefined) delete process.env.X402_FACILITATOR_URL;
    else process.env.X402_FACILITATOR_URL = saved;
  }

  child = spawn(process.execPath, [BIN, "run", "--config", join(api, "x402.sell.json")], {
    cwd: api,
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", X402_FACILITATOR_URL: facilitator.url, ...opts.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let err = "";
  child.stderr?.setEncoding("utf8").on("data", (d) => (err += d));
  const port = await waitForPort(child, () => err);
  return { port, api, facilitator, child };
}

/**
 * Pay for `path` through the server: read the 402, accept its first option
 * verbatim, and send the signature back. Verification and settlement are the
 * stub facilitator's answer.
 * @param {number} port @param {string} path @param {import("node:http").OutgoingHttpHeaders} [headers]
 */
async function pay(port, path, headers = {}) {
  const probe = await httpRequest(port, path);
  assert.equal(probe.status, 402, `probe ${path} returned ${probe.status}`);
  const header = probe.headers["payment-required"];
  assert.equal(typeof header, "string", "402 has no PAYMENT-REQUIRED");
  const required = JSON.parse(Buffer.from(/** @type {string} */ (header), "base64").toString("utf8"));
  const accepted = required.accepts[0];
  const payment = Buffer.from(JSON.stringify({ x402Version: 2, accepted, payload: {} })).toString("base64");
  return httpRequest(port, path, { headers: { ...headers, "PAYMENT-SIGNATURE": payment } });
}

/** @param {string} dir @returns {any[]} */
function sales(dir) {
  const path = join(dir, "sales.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** @param {string} file @param {string} text */
function commandFile(file, text) {
  writeFileSync(file, text);
  return file;
}

test("unpaid: 402 advertises one exact USDC price", async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const server = await startSell(t, { target: { type: "url", url: `${upstream.url}/base` } });

  const r = await httpRequest(server.port, "/v1/x");
  assert.equal(r.status, 402);
  const header = r.headers["payment-required"];
  assert.equal(typeof header, "string");
  const required = JSON.parse(Buffer.from(/** @type {string} */ (header), "base64").toString("utf8"));
  assert.equal(required.accepts.length, 1);
  const a = required.accepts[0];
  assert.equal(a.scheme, "exact");
  assert.equal(a.network, CAIP2);
  assert.equal(a.payTo, PAY_TO);
  assert.equal(a.asset, USDC);
  assert.equal(a.amount, "1000");
  assert.equal(a.maxTimeoutSeconds, 60);
  assert.equal(upstream.requests.length, 0);
});

test("paid: the upstream body is returned and one sale is appended", async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const server = await startSell(t, { target: { type: "url", url: `${upstream.url}/base` } });

  const r = await pay(server.port, "/v1/x?q=1");
  assert.equal(r.status, 200);
  const echoed = JSON.parse(r.body.toString("utf8"));
  assert.equal(echoed.method, "GET");
  assert.equal(echoed.path, "/base/v1/x?q=1");
  const response = r.headers["payment-response"];
  assert.equal(typeof response, "string");
  const settled = JSON.parse(Buffer.from(/** @type {string} */ (response), "base64").toString("utf8"));
  assert.equal(settled.success, true);
  assert.equal(settled.transaction, "0xsettled");

  assert.equal(upstream.requests.length, 1, "the unpaid probe must not reach the upstream");
  const rows = sales(server.api);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].transaction, "0xsettled");
  assert.equal(rows[0].network, CAIP2);
  assert.equal(rows[0].amount, "1000");
});

test("paid: an upstream response over 1 MiB is 502, not a buffered body", async (t) => {
  const big = await listen((req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(Buffer.alloc(2 * 1024 * 1024, 0x41));
  });
  t.after(() => big.close());
  const server = await startSell(t, { target: { type: "url", url: big.url } });

  const r = await pay(server.port, "/v1/x");
  assert.equal(r.status, 502);
  assert.match(r.body.toString("utf8"), /1 MiB/);
});

test("mainnet: the 402 advertises Base mainnet and the sale records it", async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const server = await startSell(t, { network: "base", target: { type: "url", url: upstream.url } });

  const probe = await httpRequest(server.port, "/v1/x");
  assert.equal(probe.status, 402);
  const header = probe.headers["payment-required"];
  assert.equal(typeof header, "string");
  const required = JSON.parse(Buffer.from(/** @type {string} */ (header), "base64").toString("utf8"));
  assert.equal(required.accepts.length, 1);
  const a = required.accepts[0];
  assert.equal(a.scheme, "exact");
  assert.equal(a.network, BASE_CAIP2);
  assert.equal(a.asset, BASE_USDC);
  assert.equal(a.payTo, PAY_TO);
  assert.equal(a.amount, "1000");

  const r = await pay(server.port, "/v1/x");
  assert.equal(r.status, 200);
  assert.equal(upstream.requests.length, 1, "the unpaid probe must not reach the upstream");
  const rows = sales(server.api);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].network, BASE_CAIP2);
  assert.equal(rows[0].amount, "1000");
});

test("headers: payment proofs and caller provenance never reach the upstream", async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const server = await startSell(t, { target: { type: "url", url: upstream.url } });

  const r = await pay(server.port, "/v1/x", {
    Cookie: "session=secret",
    Authorization: "Bearer secret",
    "X-Payment": "replay-me",
    Host: "forged.example",
    Forwarded: "for=1.2.3.4",
    "X-Forwarded-For": "1.2.3.4",
    "X-Forwarded-Host": "forged.example",
    "X-Real-IP": "1.2.3.4",
    "X-Test": "kept",
  });
  assert.equal(r.status, 200);
  const seen = /** @type {Record<string, string>} */ (upstream.requests[0].headers);
  for (const name of [
    "cookie",
    "authorization",
    "payment-signature",
    "x-payment",
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-real-ip",
  ]) {
    assert.equal(seen[name], undefined, `${name} leaked upstream`);
  }
  assert.equal(seen.host, `127.0.0.1:${upstream.port}`);
  assert.equal(seen["x-test"], "kept");
});

test("ssrf: // and \\ paths are 400 and the attacker receives nothing", async (t) => {
  /** @type {{ url: string }[]} */
  const attackerRequests = [];
  const attacker = await listen((req, res) => {
    attackerRequests.push({ url: req.url ?? "" });
    res.end("stolen");
  });
  t.after(() => attacker.close());
  const server = await startSell(t, { target: { type: "url", url: "http://127.0.0.1:9/base" } });

  const direct = await pay(server.port, `//127.0.0.1:${attacker.port}/x`);
  assert.equal(direct.status, 400);
  const backslash = await pay(server.port, "/\\evil.example/x");
  assert.equal(backslash.status, 400);
  assert.equal(attackerRequests.length, 0);
});

test("/healthz is free and never reaches the target", async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const server = await startSell(t, { target: { type: "url", url: upstream.url } });

  const r = await httpRequest(server.port, "/healthz");
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body.toString("utf8")), { ok: true });
  assert.equal(upstream.requests.length, 0);
});

test("cmd: the request arrives as JSON on stdin and the envelope is returned", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const seen = join(s.dir, "seen.json");
  const script = commandFile(
    join(s.dir, "echo.mjs"),
    `import { writeFileSync } from "node:fs";
let raw = "";
process.stdin.on("data", (d) => (raw += d)).on("end", () => {
  writeFileSync(process.argv[2], raw);
  process.stdout.write(JSON.stringify({ status: 201, headers: { "content-type": "text/plain" }, bodyBase64: Buffer.from("hi").toString("base64") }));
});
`,
  );
  const server = await startSell(t, { target: { type: "cmd", argv: [process.execPath, script, seen] } });

  const r = await pay(server.port, "/v1/x?q=1", { "X-Test": "yes" });
  assert.equal(r.status, 201);
  assert.equal(r.body.toString("utf8"), "hi");
  assert.equal(r.headers["content-type"], "text/plain");

  const envelope = JSON.parse(readFileSync(seen, "utf8"));
  assert.equal(envelope.method, "GET");
  assert.equal(envelope.path, "/v1/x");
  assert.equal(envelope.query, "?q=1");
  assert.equal(envelope.headers["x-test"], "yes");
  assert.equal(envelope.bodyBase64, "");
  assert.equal(sales(server.api).length, 1);
});

test("cmd: only PATH, HOME, LANG and TZ reach the child", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const script = commandFile(
    join(s.dir, "env.mjs"),
    `process.stdin.resume();
process.stdin.on("end", () => {
  const env = Buffer.from(JSON.stringify(process.env)).toString("base64");
  process.stdout.write(JSON.stringify({ status: 200, headers: { "content-type": "application/json" }, bodyBase64: env }));
});
`,
  );
  const server = await startSell(t, {
    target: { type: "cmd", argv: [process.execPath, script] },
    env: { X402_HOME: "/secret/home", FACILITATOR_KEY: "secret" },
  });

  const r = await pay(server.port, "/v1/x");
  assert.equal(r.status, 200);
  /** @type {Record<string, string>} */
  const env = JSON.parse(r.body.toString("utf8"));
  // The proxy hands the child four names, but the OS adds its own entries to
  // every process it starts (__CF_USER_TEXT_ENCODING on macOS,
  // SYSTEMROOT/TEMP/... on Windows). Spawning the same interpreter with the
  // same four names measures that baseline, so any key beyond it still fails.
  const baseline = platformEnvBaseline();
  assert.deepEqual(
    Object.keys(env).filter((k) => !ALLOWED_ENV.includes(k) && !baseline.has(k)),
    [],
    "the proxy must not add environment keys",
  );
  for (const k of ALLOWED_ENV) assert.ok(k in env, `allowed key missing: ${k}`);
  assert.equal(env.X402_HOME, undefined);
  assert.equal(env.FACILITATOR_KEY, undefined);
  assert.equal(env.X402_FACILITATOR_URL, undefined);
});

test("cmd: unparsable stdout is 502", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const script = commandFile(join(s.dir, "garbage.mjs"), `process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("not json"));\n`);
  const server = await startSell(t, { target: { type: "cmd", argv: [process.execPath, script] } });

  const r = await pay(server.port, "/v1/x");
  assert.equal(r.status, 502);
});

test("cmd: stderr is capped at 8 KiB in the 502 body", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const script = commandFile(
    join(s.dir, "stderr.mjs"),
    `process.stdin.resume(); process.stdin.on("end", () => {
  process.stderr.write("X".repeat(20 * 1024) + "END");
  process.exitCode = 1;
});
`,
  );
  const server = await startSell(t, { target: { type: "cmd", argv: [process.execPath, script] } });

  const r = await pay(server.port, "/v1/x");
  assert.equal(r.status, 502);
  const body = r.body.toString("utf8");
  assert.ok(body.length <= 8 * 1024 + 100, `body is ${body.length} bytes`);
  assert.equal(body.includes("END"), false);
});

test("cmd: more than 1 MiB of stdout is 502 and the child is killed", { skip: WIN || HEAVY }, async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const pidFile = join(s.dir, "pid");
  const script = commandFile(
    join(s.dir, "flood.mjs"),
    `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.stdin.resume();
process.stdin.on("end", () => {
  const block = "A".repeat(64 * 1024);
  for (;;) process.stdout.write(block);
});
`,
  );
  const server = await startSell(t, { target: { type: "cmd", argv: [process.execPath, script] } });

  const r = await pay(server.port, "/v1/x");
  assert.equal(r.status, 502);
  const pid = Number(readFileSync(pidFile, "utf8"));
  await waitDead(pid);
});

test("cmd: a 40 s child is 502 at 30 s and the process group is killed", { skip: WIN || HEAVY }, async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const pidFile = join(s.dir, "pid");
  const script = commandFile(
    join(s.dir, "sleep.mjs"),
    `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.stdin.resume();
setTimeout(() => {}, 40_000);
`,
  );
  const server = await startSell(t, { target: { type: "cmd", argv: [process.execPath, script] } });

  const started = Date.now();
  const r = await pay(server.port, "/v1/x");
  const elapsed = Date.now() - started;
  assert.equal(r.status, 502);
  assert.ok(elapsed >= 29_000, `returned after ${elapsed} ms`);
  assert.ok(elapsed < 38_000, `returned after ${elapsed} ms`);
  const pid = Number(readFileSync(pidFile, "utf8"));
  await waitDead(pid);
});

test("invalid config is exit 5 before the port is bound", async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  writeFileSync(join(s.dir, "bad.json"), JSON.stringify({ price: "0.001", payTo: PAY_TO, network: "base-sepolia", target: { type: "url", url: "http://127.0.0.1:9" }, prie: "typo" }));
  const r = spawnSync(process.execPath, [BIN, "run", "--config", join(s.dir, "bad.json")], {
    env: { ...process.env, PORT: "0" },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(r.status, 5);
  assert.match(r.stderr, /unknown key prie/);
});

test("generated project: npm install and npm start answer /healthz", { skip: process.env.X402_INSTALL_TESTS !== "1" }, async (t) => {
  const s = scratch();
  t.after(s.cleanup);
  const api = join(s.dir, "paid-api");
  await wrap({ target: { type: "url", url: "http://127.0.0.1:9" }, price: "0.001", payTo: PAY_TO, network: "base-sepolia", out: api });

  const install = spawnSync(WIN ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], {
    cwd: api,
    encoding: "utf8",
    shell: WIN,
    timeout: 600_000,
  });
  assert.equal(install.status, 0, install.stderr);
  const imported = spawnSync(process.execPath, ["--input-type=module", "-e", 'await import("./mcp.js")'], {
    cwd: api,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(imported.status, 0, imported.stderr);

  const child = spawn(WIN ? "npm.cmd" : "npm", ["start"], {
    cwd: api,
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", X402_FACILITATOR_URL: "http://127.0.0.1:9" },
    stdio: ["ignore", "pipe", "pipe"],
    shell: WIN,
    detached: !WIN,
  });
  let err = "";
  child.stderr?.setEncoding("utf8").on("data", (d) => (err += d));
  t.after(() => {
    if (child.pid === undefined) return;
    if (WIN) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
    else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  });
  const port = await waitForPort(child, () => err);
  const r = await httpRequest(port, "/healthz");
  assert.equal(r.status, 200);
});

/** Poll until a process is gone; a killed group cannot leave an orphan. @param {number} pid */
async function waitDead(pid) {
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`child ${pid} is still alive`);
}