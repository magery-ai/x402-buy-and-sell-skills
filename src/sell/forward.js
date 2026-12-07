// The one forwarding path shared by the HTTP server and the MCP tool.
import { spawn } from "node:child_process";
/** @typedef {import("./config.js").SellConfig} SellConfig */
/** @typedef {{ method: string, url: string, headers: Record<string, string>, body: Buffer }} ForwardRequest */
/** @typedef {{ status: number, headers: Record<string, string>, body: Buffer }} ForwardResult */
const MAX_STDOUT = 1024 * 1024;
const MAX_RESPONSE = 1024 * 1024;
const MAX_STDERR = 8 * 1024;
const TIMEOUT_MS = 30_000;
const WINDOWS = process.platform === "win32";
const PLACEHOLDER = "http://x402.invalid";
const HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];
const DROP_REQUEST = new Set([...HOP, "cookie", "authorization", "payment-signature", "x-payment", "host", "forwarded", "x-real-ip", "content-length"]);
const DROP_RESPONSE = new Set([...HOP, "content-length", "content-encoding"]);
export class ForwardError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.name = "ForwardError"; this.status = status;
  }
}
/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));
/** @param {Record<string, string>} headers @returns {Record<string, string>} */
const requestHeaders = (headers) => Object.fromEntries(Object.entries(headers)
  .filter(([n, v]) => typeof v === "string" && !DROP_REQUEST.has(n.toLowerCase()) && !n.toLowerCase().startsWith("x-forwarded-"))
  .map(([n, v]) => [n.toLowerCase(), v]));
/** Reject `//`, `\` and absolute targets before the join. @param {string} raw @returns {URL} */
function requestPath(raw) {
  if (raw.startsWith("//") || raw.includes("\\") || /%5c/i.test(raw)) throw new ForwardError(400, "unsafe request path");
  /** @type {URL} */
  let parsed;
  try { parsed = new URL(raw, PLACEHOLDER); } catch { throw new ForwardError(400, "unparsable request path"); }
  if (parsed.origin !== PLACEHOLDER) throw new ForwardError(400, "absolute request paths are not forwarded");
  return parsed;
}
/** @param {Response} response @returns {Record<string, string>} */
const responseHeaders = (response) => Object.fromEntries([...response.headers].filter(([n]) => !DROP_RESPONSE.has(n.toLowerCase())));
/** Count bytes as they arrive; aborting the controller tears the fetch down at the cap. @param {Response} response @param {AbortController} controller @returns {Promise<Buffer>} */
async function readCapped(response, controller) {
  const chunks = /** @type {Buffer[]} */ ([]); let total = 0;
  for await (const chunk of response.body ?? []) {
    if ((total += chunk.byteLength) > MAX_RESPONSE) { controller.abort(); throw new ForwardError(502, "target response exceeded 1 MiB"); }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
/** @param {Extract<SellConfig["target"], { type: "url" }>} target @param {ForwardRequest} request @returns {Promise<ForwardResult>} */
async function forwardUrl(target, request) {
  const base = new URL(target.url), parsed = requestPath(request.url);
  const upstream = new URL(base.origin + base.pathname.replace(/\/+$/, "") + parsed.pathname + parsed.search);
  if (upstream.origin !== base.origin) throw new ForwardError(400, "request path escaped the configured origin");
  const controller = new AbortController();
  const body = request.method === "GET" || request.method === "HEAD" ? {} : { body: new Uint8Array(request.body) };
  const init = /** @type {RequestInit} */ ({ method: request.method, headers: requestHeaders(request.headers), redirect: "manual", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]), ...body });
  const response = await fetch(upstream, init).catch((e) => { throw new ForwardError(502, `upstream request failed: ${msg(e)}`); });
  try { return { status: response.status, headers: responseHeaders(response), body: await readCapped(response, controller) }; } catch (e) {
    if (e instanceof ForwardError) throw e;
    throw new ForwardError(502, `upstream response failed: ${msg(e)}`);
  }
}
/** @param {Record<string, unknown>} json @param {string} stderr @returns {ForwardResult} */
function envelope(json, stderr) {
  const { status, headers, bodyBase64 } = json;
  const bad = !Number.isInteger(status) || /** @type {number} */ (status) < 100 || /** @type {number} */ (status) > 599;
  if (bad || typeof bodyBase64 !== "string" || typeof headers !== "object" || headers === null || Array.isArray(headers)) {
    throw new ForwardError(502, `target returned an invalid envelope${stderr ? `: ${stderr}` : ""}`);
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const [raw, value] of Object.entries(headers)) {
    const name = raw.toLowerCase();
    if (typeof value === "string" && !/[\r\n]/.test(name + value) && !DROP_RESPONSE.has(name)) out[name] = value;
  }
  return { status: /** @type {number} */ (status), headers: out, body: Buffer.from(bodyBase64, "base64") };
}
/** @param {import("node:child_process").ChildProcess} child */
function killGroup(child) {
  try {
    if (!WINDOWS && child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch { /* already gone */ }
}
/** Spawn as a process-group leader, counting stdout while reading. @param {string[]} argv @param {string} input @returns {Promise<ForwardResult>} */
function runCommand(argv, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LANG: process.env.LANG ?? "C.UTF-8", TZ: process.env.TZ ?? "UTC" },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      detached: !WINDOWS,
    });
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    let done = false;
    let out = Buffer.alloc(0);
    let err = Buffer.alloc(0);
    /** @param {string} reason */
    const fail = (reason) => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      killGroup(child);
      reject(new ForwardError(502, reason));
    };
    timer = setTimeout(() => fail("target timed out after 30 s"), TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      if (done) return;
      out = Buffer.concat([out, chunk]);
      if (out.length > MAX_STDOUT) fail("target wrote more than 1 MiB to stdout");
    });
    child.stderr.on("data", (chunk) => {
      if (err.length < MAX_STDERR) err = Buffer.concat([err, chunk]).subarray(0, MAX_STDERR);
    });
    child.on("error", (e) => fail(`target failed to start: ${msg(e)}`));
    child.on("close", (code) => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      const detail = err.toString("utf8").trim();
      if (code !== 0) return reject(new ForwardError(502, `target exited ${code}${detail ? `: ${detail}` : ""}`));
      /** @type {unknown} */
      let parsed;
      try {
        parsed = JSON.parse(out.toString("utf8"));
      } catch {
        return reject(new ForwardError(502, `target returned unparsable stdout${detail ? `: ${detail}` : ""}`));
      }
      if (typeof parsed !== "object" || parsed === null) return reject(new ForwardError(502, "target returned a non-object envelope"));
      try {
        resolve(envelope(/** @type {Record<string, unknown>} */ (parsed), detail));
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
/**
 * @param {SellConfig["target"]} target
 * @param {ForwardRequest} request
 * @returns {Promise<ForwardResult>}
 */
export async function forwardTarget(target, request) {
  if (target.type === "url") return forwardUrl(target, request);
  const parsed = requestPath(request.url);
  const input = JSON.stringify({ method: request.method, path: parsed.pathname, query: parsed.search, headers: requestHeaders(request.headers), bodyBase64: request.body.toString("base64") });
  return runCommand(target.argv, input);
}