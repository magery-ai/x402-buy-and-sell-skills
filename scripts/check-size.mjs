#!/usr/bin/env node
// Line-count gate: every file under src/, bin/ and
// scripts/ must be at most 150 lines. All files count, not only .js/.mjs, so a 500-line
// .cjs or .sh cannot slip past an extension filter.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MAX = 150;
const ROOTS = ["src", "bin", "scripts"];

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : e.isFile() ? [p] : [];
  });
}

/** @param {string} text @returns {number} */
function countLines(text) {
  if (text === "") return 0;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

const files = ROOTS.flatMap(walk);
const over = files
  .map((f) => ({ f: f.replace(/\\/g, "/"), n: countLines(readFileSync(f, "utf8")) }))
  .filter(({ n }) => n > MAX);

for (const { f, n } of over) console.error(`${f}: ${n} lines (max ${MAX})`);
if (over.length) {
  console.error(`check-size: ${over.length} file(s) over ${MAX} lines`);
  process.exitCode = 1;
} else {
  console.log(`check-size: ${files.length} files, all <= ${MAX} lines`);
}
