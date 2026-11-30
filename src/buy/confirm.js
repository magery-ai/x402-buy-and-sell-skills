// The human half of approval. The answer is the amount,
// not "y", because a confirmation that can be typed by reflex is not a check.
// No TTY means no human: refuse rather than read a pipe an agent controls.
// Kept out of guard.js only to hold both files inside the audit limit.

import { formatUsdc, parseUsdc } from "../shared/amount.js";

/** @typedef {import("../shared/types.js").Micro} Micro */

/**
 * The prompt shows what the human is approving. `path` and `input` are
 * optional so tests can drive a fake terminal.
 * @param {Micro} amount @param {string} host @param {string} payTo @param {string} network
 * @param {string} [path] @param {NodeJS.ReadStream} [input]
 * @returns {Promise<boolean>}
 */
export async function ttyConfirm(amount, host, payTo, network, path = "", input = process.stdin) {
  if (!input.isTTY) return false;
  process.stderr.write(
    `\nPay ${formatUsdc(amount)} USDC on ${network}\nto ${payTo}\nfor ${host}${path}\nType the amount to approve: `,
  );
  try {
    return parseUsdc((await readLine(input)).trim()) === amount;
  } catch {
    return false;
  }
}

/**
 * One line, then stop: the terminal owns editing and echo, we only need the
 * answer. A closed stdin resolves with whatever was typed, which the parse
 * rejects.
 * @param {NodeJS.ReadStream} input @returns {Promise<string>}
 */
function readLine(input) {
  return new Promise((resolve) => {
    let buf = "";
    /** @param {unknown} chunk */
    const onData = (chunk) => {
      buf += String(chunk);
      const end = buf.indexOf("\n");
      if (end === -1) return;
      input.off("data", onData);
      input.pause();
      resolve(buf.slice(0, end));
    };
    input.on("data", onData);
    input.once("end", () => resolve(buf));
    input.resume();
  });
}