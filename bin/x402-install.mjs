#!/usr/bin/env node
// `x402-install`: copy the two skill documentation trees, print
// every path written, and remove only those paths. Unknown agents and bad
// arguments are exit 5; nothing is guessed.
import { homedir } from "node:os";
import { install, resolveSkillsRoot, uninstall } from "../src/install.js";

const USAGE = `Usage: x402-install --agent <claude|openclaw|codex> [--dir personal] [--uninstall]

Copies only SKILL.md and references/ for x402-buy and x402-sell into the
agent's skills directory and prints every path it wrote. --uninstall removes
only what it wrote. Unknown agents are refused, never guessed.
`;

/** @param {string} message @returns {never} */
function usage(message) {
  process.stderr.write(`x402-install: ${message}\n\n${USAGE}`);
  process.exitCode = 5;
  throw new Error("usage");
}

/** @param {unknown} e @returns {string} */
const msg = (e) => (e instanceof Error ? e.message : String(e));

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  process.stdout.write(USAGE);
} else {
  /** @type {string} */
  let agent = "";
  /** @type {"shared" | "personal"} */
  let dir = "shared";
  let remove = false;
  try {
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === "--agent") {
        const value = argv[++i];
        if (value === undefined || value.startsWith("--")) usage("--agent needs a value");
        agent = value;
      } else if (arg === "--dir") {
        const value = argv[++i];
        if (value !== "shared" && value !== "personal") usage("--dir must be personal or shared");
        dir = value;
      } else if (arg === "--uninstall") {
        remove = true;
      } else {
        usage(`unknown argument ${JSON.stringify(arg)}`);
      }
    }
    if (agent === "") usage("--agent is required");
    const home = homedir();
    const opts = { dir };
    if (remove) {
      await uninstall(agent, home, opts);
      process.stdout.write(`removed x402-buy and x402-sell from ${resolveSkillsRoot(agent, home, opts)}\n`);
    } else {
      for (const path of await install(agent, home, opts)) process.stdout.write(`${path}\n`);
    }
  } catch (e) {
    // usage() has already written its own message and set exit 5.
    if (msg(e) !== "usage") {
      process.stderr.write(`x402-install: ${msg(e)}\n`);
      process.exitCode = 5;
    }
  }
}