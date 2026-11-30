// The installer: copy only the two skill documentation trees into
// an agent's skills root, and remove only those files again. Code stays in the
// package, so a copied folder never needs a node_modules ancestor of its own.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {{ dir?: "shared" | "personal" }} InstallOptions */

const SKILLS = ["x402-buy", "x402-sell"];
const AGENTS = ["claude", "openclaw", "codex"];
const REFS = "references";
const SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..", "skills");

/** @param {string} name @returns {string} */
function envDir(name) {
  const value = process.env[name];
  return value === undefined || value === "" ? "" : value;
}

/**
 * The path table. Unknown agents are refused rather than
 * guessed: a wrong directory is worse than a clear error.
 * @param {string} agent @param {string} home @param {InstallOptions} [opts]
 * @returns {string}
 */
export function resolveSkillsRoot(agent, home, opts = {}) {
  if (!AGENTS.includes(agent)) throw new Error(`unknown agent ${JSON.stringify(agent)}; expected one of ${AGENTS.join(", ")}`);
  const dir = opts.dir ?? "shared";
  if (dir !== "shared" && dir !== "personal") throw new Error(`--dir must be shared or personal, got ${JSON.stringify(dir)}`);
  if (agent === "claude") {
    if (dir === "personal") throw new Error("claude has one skills directory; --dir personal is for openclaw");
    return join(home, ".claude", "skills");
  }
  if (agent === "openclaw") {
    if (dir === "personal") return join(home, ".agents", "skills");
    const state = envDir("OPENCLAW_STATE_DIR");
    return join(state === "" ? join(home, ".openclaw") : state, "skills");
  }
  // codex: $CODEX_HOME when set, else the personal skills directory.
  const codex = envDir("CODEX_HOME");
  return join(codex === "" ? join(home, ".agents") : codex, "skills");
}

/**
 * The files this version ships for one skill, relative to its directory.
 * @param {string} skill @returns {string[]}
 */
function filesFor(skill) {
  const dir = join(SOURCE, skill);
  const refs = readdirSync(join(dir, REFS), { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(REFS, entry.name))
    .sort();
  return ["SKILL.md", ...refs];
}

/**
 * @param {string} agent @param {string} home @param {InstallOptions} [opts]
 * @returns {Promise<string[]>} every path written, in copy order
 */
export async function install(agent, home, opts = {}) {
  const root = resolveSkillsRoot(agent, home, opts);
  /** @type {string[]} */
  const written = [];
  for (const skill of SKILLS) {
    for (const rel of filesFor(skill)) {
      const target = join(root, skill, rel);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(SOURCE, skill, rel), target);
      written.push(target);
    }
  }
  return written;
}

/**
 * Remove the paths this installer owns, then any directory left empty. A file
 * the user added under a skill directory is not ours and stays.
 * @param {string} agent @param {string} home @param {InstallOptions} [opts]
 * @returns {Promise<void>}
 */
export async function uninstall(agent, home, opts = {}) {
  const root = resolveSkillsRoot(agent, home, opts);
  for (const skill of SKILLS) {
    const skillDir = join(root, skill);
    for (const rel of filesFor(skill)) {
      const target = join(skillDir, rel);
      if (existsSync(target)) rmSync(target);
    }
    const refs = join(skillDir, REFS);
    if (existsSync(refs) && readdirSync(refs).length === 0) rmdirSync(refs);
    if (existsSync(skillDir) && readdirSync(skillDir).length === 0) rmdirSync(skillDir);
  }
}