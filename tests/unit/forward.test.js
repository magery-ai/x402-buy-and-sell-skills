// @ts-check
// The URL target must obey the same 1 MiB response ceiling as the command
// target obeys on stdout. Reading the whole body with arrayBuffer() let an
// upstream stream the seller's memory full; the cap has to be enforced while
// the bytes arrive, and the fetch has to be aborted once it is crossed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { forwardTarget, ForwardError } from "../../src/sell/forward.js";

const MiB = 1024 * 1024;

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

test("url: a response over 1 MiB is a ForwardError and the fetch is aborted", async () => {
  let sent = 0;
  const upstream = await listen((req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    const block = Buffer.alloc(64 * 1024, 0x41);
    // Paced, so the abort has a real chance to arrive before the last block:
    // a client that buffers everything would keep reading to 2 MiB.
    const timer = setInterval(() => {
      if (res.destroyed || sent >= 2 * MiB) {
        clearInterval(timer);
        res.end();
        return;
      }
      sent += block.length;
      res.write(block);
    }, 5);
    res.on("close", () => clearInterval(timer));
  });
  try {
    await assert.rejects(
      forwardTarget(
        { type: "url", url: upstream.url },
        { method: "GET", url: "/big", headers: {}, body: Buffer.alloc(0) },
      ),
      (e) => e instanceof ForwardError && /1 MiB/.test(e.message),
    );
    assert.ok(sent < 2 * MiB, `the upstream was still streaming: ${sent} bytes`);
  } finally {
    await upstream.close();
  }
});
