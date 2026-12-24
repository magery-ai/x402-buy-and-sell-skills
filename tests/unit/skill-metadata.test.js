// @ts-check
// ClawHub reads the card from files inside each skill folder: agents/openai.yaml
// for the display name, the short summary and the icon paths, and assets/icon.png
// for the image itself. A folder that ships one without the other publishes a
// null icon, so the pair is pinned here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const SKILLS = ["x402-buy", "x402-sell"];
/** @param {string} rel @returns {string} */
const read = (rel) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

test("each skill ships agents/openai.yaml pointing at its own square icon", () => {
  for (const skill of SKILLS) {
    const dir = `skills/${skill}`;
    const yaml = read(`${dir}/agents/openai.yaml`);
    assert.match(yaml, /^\s{2}display_name: "x402-/m, `${dir} has no display_name`);
    assert.match(yaml, /^\s{2}short_description: ".{40,300}"$/m, `${dir} short_description is over 300 chars`);
    assert.match(yaml, /^\s{2}icon_small: "\.\/assets\/icon\.png"$/m, `${dir} icon_small path`);
    assert.match(yaml, /^\s{2}icon_large: "\.\/assets\/icon\.png"$/m, `${dir} icon_large path`);
    const icon = join(ROOT, dir, "assets", "icon.png");
    assert.ok(existsSync(icon), `${dir}/assets/icon.png is missing`);
    assert.ok(statSync(icon).size <= 512 * 1024, `${dir} icon is over 512 KiB`);
  }
});

test("both skills carry the ClawHub frontmatter and a monetize-led sell description", () => {
  for (const skill of SKILLS) {
    const text = read(`skills/${skill}/SKILL.md`);
    assert.match(text, /^---\nname: x402-/, `${skill} lost its frontmatter name`);
    assert.match(text, /^description: .+$/m, `${skill} has no description`);
    assert.match(text, /^license: MIT$/m, `${skill} has no license`);
    assert.match(text, /^  openclaw:\n    emoji: ".+"\n    homepage: "https:\/\/github\.com\/magery-ai\/x402-buy-and-sell-skills"$/m, `${skill} openclaw metadata`);
  }
  assert.match(read("skills/x402-sell/SKILL.md"), /^description: .*\bmonetize\b/im);
});

test("package-lock and package.json agree on the release version", () => {
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
});
