// project-skills — the project-local canonical skill tree. A game project writes its own skills to
// .playdreams/project-skills/local-<slug>/ (never shipped, never touched by an update); the projection
// maps them to .claude/skills/ beside the harness's own. In the harness dev repo a new skill is a
// shipped one instead, under .playdreams/skills/<slug>/. Every name carries the `local-` prefix, so a
// project skill can never collide with (or be mistaken for) a harness skill.
import nodeFs from "node:fs";
import { join } from "node:path";
import { inHarnessDevRepo } from "./dev-repo.mjs";
import { checkDraftText } from "./skill-check.mjs";
import { LOCAL_PREFIX, PROJECT_SKILLS_DIR } from "./skills.mjs";

export { LOCAL_PREFIX, PROJECT_SKILLS_DIR };

// Agent Skills names cap at 64 chars; a project name spends 6 of them on `local-`.
export const MAX_SLUG_CHARS = { project: 64 - LOCAL_PREFIX.length, harness: 64 };

/** Drop trailing `-` tokens until `slug` fits `max`; a single over-long token is cut at `max`. */
export function shortenSlug(slug, max) {
  const tokens = String(slug).split("-");
  while (tokens.length > 1 && tokens.join("-").length > max) tokens.pop();
  return tokens.join("-").slice(0, max).replace(/-+$/, "");
}

/** Where a new skill for `slug` is written: a shipped skill in the dev repo, a project skill elsewhere. */
export function skillTarget(root, slug, { fsLike = nodeFs } = {}) {
  if (inHarnessDevRepo(root, fsLike)) {
    const name = shortenSlug(slug, MAX_SLUG_CHARS.harness);
    return { dir: `.playdreams/skills/${name}`, name, scope: "harness" };
  }
  const name = `${LOCAL_PREFIX}${shortenSlug(slug, MAX_SLUG_CHARS.project)}`;
  return { dir: `${PROJECT_SKILLS_DIR}/${name}`, name, scope: "project" };
}

/** `.playdreams/project-skills/<n>/<rest>` -> `.claude/skills/<n>/<rest>`, else null. */
export function projectSkillProjection(rel) {
  const p = String(rel).replaceAll("\\", "/");
  const m = p.match(/^\.playdreams\/project-skills\/([^/]+)\/(.+)$/);
  return m ? `.claude/skills/${m[1]}/${m[2]}` : null;
}

/** One `invalid project skill: <path>: <error>` line per problem in the project skill tree. */
export function invalidProjectSkills(root, { fsLike = nodeFs } = {}) {
  const base = join(root, PROJECT_SKILLS_DIR);
  if (!fsLike.existsSync(base)) return [];
  const out = [];
  for (const e of fsLike.readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const path = `${PROJECT_SKILLS_DIR}/${e.name}/SKILL.md`;
    const bad = (error) => out.push(`invalid project skill: ${path}: ${error}`);
    if (!e.name.startsWith(LOCAL_PREFIX)) bad(`name does not start with "${LOCAL_PREFIX}"`);
    const abs = join(root, path);
    if (!fsLike.existsSync(abs)) {
      bad("missing SKILL.md");
      continue;
    }
    const prefix = `${e.name}/SKILL.md: `;
    for (const err of checkDraftText(fsLike.readFileSync(abs, "utf8"), { name: e.name }))
      bad(err.startsWith(prefix) ? err.slice(prefix.length) : err);
  }
  return out.sort();
}
