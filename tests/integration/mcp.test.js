// @ts-check
// Task 12: the MCP paywall. A spawned seller speaks MCP over stdio; the
// caller pays inside the tool call, the handler calls the target once, and
// nothing loops back through the HTTP server (which is not running here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wrap } from "../../src/sell/wrap.js";

const BIN = join(import.meta.dirname, "..", "..", "bin", "x402-sell.mjs");
const PAY_TO = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const CAIP2 = "eip155:84532";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

/** @returns {{ dir: string, cleanup: () => void }} */
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "x402-mcp-it-"));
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
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve(undefined));
      }),
  };
}

/** The facilitator calls the MCP wrapper makes, answered without a chain. */
async function startFacilitator() {
  return listen(async (req, res) => {
    await readBody(req);
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/supported") {
      res.end(JSON.stringify({ kinds: [{ x402Version: 2, scheme: "exact", network: CAIP2 }], extensions: [], signers: {} }));
    } else if (req.url === "/verify") {
      res.end(JSON.stringify({ isValid: true, payer: PAY_TO }));
    } else if (req.url === "/settle") {
      res.end(JSON.stringify({ success: true, transaction: "0xsettled", network: CAIP2 }));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
}

/** An upstream that records every request it sees. */
async function startUpstream() {
  /** @type {{ method: string, url: string, body: Buffer }[]} */
  const requests = [];
  const h = await listen(async (req, res) => {
    const body = await readBody(req);
    requests.push({ method: req.method ?? "", url: req.url ?? "", body });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  return { ...h, requests };
}

/**
 * One MCP session over newline-delimited JSON on the child's stdio.
 * @param {import("node:child_process").ChildProcess} child
 */
class Session {
  /** @param {import("node:child_process").ChildProcess} child */
  constructor(child) {
    this.child = child;
    this.next = 0;
    /** @type {Map<number, { resolve: (m: any) => void, reject: (e: Error) => void }>} */
    this.pending = new Map();
    this.buffer = "";
    this.stdout = "";
    this.stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (/** @type {string} */ d) => {
      this.stdout += d;
      this.buffer += d;
      let at = this.buffer.indexOf("\n");
      while (at !== -1) {
        const line = this.buffer.slice(0, at).replace(/\r$/, "");
        this.buffer = this.buffer.slice(at + 1);
        if (line !== "") this.receive(line);
        at = this.buffer.indexOf("\n");
      }
    });
    child.stderr?.setEncoding("utf8").on("data", (/** @type {string} */ d) => (this.stderr += d));
    child.on("exit", (/** @type {number | null} */ code) => {
      for (const p of this.pending.values()) p.reject(new Error(`mcp exited ${code}\nstdout: ${this.stdout}\nstderr: ${this.stderr}`));
      this.pending.clear();
    });
  }

  /** @param {string} line */
  receive(line) {
    /** @type {{ id?: number }} */
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      for (const p of this.pending.values()) p.reject(new Error(`mcp wrote non-JSON to stdout: ${line}`));
      this.pending.clear();
      return;
    }
    const waiting = message.id === undefined ? undefined : this.pending.get(message.id);
    if (waiting === undefined) return;
    this.pending.delete(/** @type {number} */ (message.id));
    waiting.resolve(message);
  }

  /**
   * @param {string} method @param {Record<string, unknown>} params
   * @returns {Promise<any>}
   */
  request(method, params) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out\nstdout: ${this.stdout}\nstderr: ${this.stderr}`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  /** @param {string} method @param {Record<string, unknown>} params */
  notify(method, params) {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }
}

/**
 * Wrap a project, start `x402-sell mcp`, and complete the handshake.
 * @param {import("node:test").TestContext} t
 * @param {import("../../src/sell/config.js").SellConfig["target"]} target
 */
async function startMcp(t, target) {
  const s = scratch();
  const api = join(s.dir, "paid-api");
  await wrap({ target, price: "0.001", payTo: PAY_TO, network: "base-sepolia", out: api });
  const facilitator = await startFacilitator();
  const child = spawn(process.execPath, [BIN, "mcp", "--config", join(api, "x402.sell.json")], {
    cwd: api,
    env: { ...process.env, X402_FACILITATOR_URL: facilitator.url },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(async () => {
    await stopChild(child);
    await facilitator.close();
    s.cleanup();
  });
  const session = new Session(child);
  const init = await session.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "0.0.0" },
  });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  session.notify("notifications/initialized", {});
  return { session, api };
}

/** @param {any} result @returns {any} */
function accepted(result) {
  const required = result.structuredContent;
  assert.equal(required.x402Version, 2);
  assert.equal(required.accepts.length, 1);
  return required.accepts[0];
}

test("tools/list: the one tool is fetch_target", async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const { session } = await startMcp(t, { type: "url", url: upstream.url });

  const listed = await session.request("tools/list", {});
  assert.deepEqual(listed.result.tools.map((/** @type {any} */ tool) => tool.name), ["fetch_target"]);
  assert.equal(upstream.requests.length, 0);
});

test("unpaid: the tool call returns one exact USDC challenge", async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const { session } = await startMcp(t, { type: "url", url: `${upstream.url}/base` });

  const reply = await session.request("tools/call", { name: "fetch_target", arguments: { path: "/v1/x" } });
  assert.equal(reply.result.isError, true);
  const a = accepted(reply.result);
  assert.equal(a.scheme, "exact");
  assert.equal(a.network, CAIP2);
  assert.equal(a.payTo, PAY_TO);
  assert.equal(a.asset, USDC);
  assert.equal(a.amount, "1000");
  assert.equal(a.maxTimeoutSeconds, 60);
  assert.equal(upstream.requests.length, 0);
});

test("paid: the target is called once and its body is returned", async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const { session, api } = await startMcp(t, { type: "url", url: `${upstream.url}/base` });

  const challenge = await session.request("tools/call", { name: "fetch_target", arguments: { path: "/v1/x?q=1" } });
  const payment = { x402Version: 2, accepted: accepted(challenge.result), payload: {} };
  const paid = await session.request("tools/call", {
    name: "fetch_target",
    arguments: { path: "/v1/x?q=1" },
    _meta: { "x402/payment": payment },
  });

  assert.equal(paid.result.isError, undefined);
  const body = JSON.parse(paid.result.content[0].text);
  assert.deepEqual(body, { ok: true, path: "/base/v1/x?q=1" });
  assert.equal(upstream.requests.length, 1, "the target must be called once, not once per endpoint");
  assert.equal(paid.result._meta["x402/payment-response"].success, true);

  const sales = readFileSync(join(api, "sales.jsonl"), "utf8").trim().split("\n");
  assert.equal(sales.length, 1);
  assert.equal(JSON.parse(sales[0]).transaction, "0xsettled");
});

test("a public target without recorded consent exits 5 before serving", async () => {
  const s = scratch();
  try {
    const config = join(s.dir, "x402.sell.json");
    writeFileSync(
      config,
      JSON.stringify({
        price: "0.001",
        payTo: PAY_TO,
        network: "base-sepolia",
        target: { type: "url", url: "https://api.example.com/v1" },
      }),
    );
    const child = spawn(process.execPath, [BIN, "mcp", "--config", config], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr?.setEncoding("utf8").on("data", (d) => (err += d));
    const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c)));
    assert.equal(code, 5, err);
    assert.match(err, /allow-public-target|allowPublic/);
    assert.equal(existsSync(join(s.dir, "sales.jsonl")), false);
  } finally {
    s.cleanup();
  }
});