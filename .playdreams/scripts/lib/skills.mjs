// skills — the one discovery of canonical SKILL.md files: .playdreams/skills/*, every
// .playdreams/engines/*/skills/*, the vendored Phaser snapshot, and a project's own
// .playdreams/project-skills/* (marked `local`). Shared by the skill linters so a new skill location
// is added in one place. Frontmatter is single-line `key: value`.
// Pattern from scenario-labs/skills scripts/lib/skills.mjs (MIT, (c) 2026 Scenario).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const VENDORED_ROOTS = [".playdreams/engines/web/agent-extensions/phaser-skills"];
// A project's own skills (never shipped, never overwritten by an update); every name carries the prefix.
export const PROJECT_SKILLS_DIR = ".playdreams/project-skills";
export const LOCAL_PREFIX = "local-";

function skillDirs(root, rel) {
  const abs = join(root, rel);
  if (!existsSync(abs)) return [];
  return readdirSync(abs, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(abs, e.name, "SKILL.md")))
    .map((e) => `${rel}/${e.name}`);
}

export function listCanonicalSkills(root = ".") {
  const roots = [".playdreams/skills", ...VENDORED_ROOTS, PROJECT_SKILLS_DIR];
  const engines = join(root, ".playdreams", "engines");
  if (existsSync(engines))
    for (const e of readdirSync(engines, { withFileTypes: true }))
      if (e.isDirectory()) roots.push(`.playdreams/engines/${e.name}/skills`);
  return roots
    .flatMap((r) => skillDirs(root, r))
    .sort()
    .map((dir) => ({
      dir,
      name: dir.split("/").at(-1),
      path: `${dir}/SKILL.md`,
      vendored: VENDORED_ROOTS.some((v) => dir.startsWith(`${v}/`)),
      ...(dir.startsWith(`${PROJECT_SKILLS_DIR}/`) ? { local: true } : {}),
    }));
}

export function parseSkill(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv)
      fields[kv[1]] = kv[2]
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .replace(/^'(.*)'$/, "$1");
  }
  return { fields, body: m[2] };
}

export function readSkill(root, skill) {
  return parseSkill(readFileSync(join(root, skill.path), "utf8"));
}
