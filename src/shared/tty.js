// One line from a terminal, then stop: the terminal owns editing and echo, we
// only need the answer. A closed stdin resolves with whatever was typed, which
// the caller's parser rejects. No TTY means no human: the callers refuse rather
// than read a pipe an agent controls.

/**
 * @param {NodeJS.ReadStream} input
 * @returns {boolean}
 */
export function isTTY(input) {
  return /** @type {{ isTTY?: boolean }} */ (/** @type {unknown} */ (input)).isTTY === true;
}

/**
 * @param {NodeJS.ReadStream} input
 * @returns {Promise<string>}
 */
export function readLine(input) {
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