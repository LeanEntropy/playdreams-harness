// skill-check — the decidable rules for a SKILL.md, shipped so a project can validate the skills it
// writes. The harness-dev linters (skill-frontmatter, skill-style-lint) re-export these.
// Adapted from scenario-labs/skills scripts/lib/skills.mjs + check-style.sh (MIT, (c) 2026 Scenario).
import { parseSkill } from "./skills.mjs";

// mainSessionOnly: true is read by hooks/main-session-skill-gate.mjs (denies the skill in a subagent).
export const ALLOWED_FIELDS = ["name", "description", "globs", "mainSessionOnly"];
export const WORD_TARGET = 1000;
export const WORD_CAP = 2500;
export const TRIGGER_RE =
  /\b(use (this skill )?(when|after|before|once)|run (when|after|before|once|on|from)|on request|triggers? on|whenever)\b/i;
export const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_NAME_CHARS = 64;
export const MAX_DESCRIPTION_CHARS = 1024;

export const hasTrigger = (description) => TRIGGER_RE.test(description ?? "");
export const wordCount = (body) => (body.match(/\S+/g) ?? []).length;

export function checkFrontmatter(skill, parsed) {
  if (!parsed) return [`${skill.path}: no frontmatter block`];
  const f = parsed.fields;
  const errors = [];
  if (!f.name) errors.push(`${skill.path}: name is missing`);
  else if (f.name !== skill.name)
    errors.push(`${skill.path}: name "${f.name}" does not match the directory "${skill.name}"`);
  if (!f.description) errors.push(`${skill.path}: description is missing or empty`);
  else if ([">", "|", ">-", "|-"].includes(f.description))
    errors.push(`${skill.path}: description must be single-line`);
  for (const k of Object.keys(f))
    if (!ALLOWED_FIELDS.includes(k)) errors.push(`${skill.path}: unknown field "${k}"`);
  return errors;
}

export function checkSkill(skill, parsed, frozen = {}) {
  const errors = [];
  const warnings = [];
  if (!parsed) return { errors: [`${skill.dir}: no frontmatter`], warnings };
  if (!skill.vendored && !hasTrigger(parsed.fields.description))
    errors.push(
      `${skill.dir}: description has no trigger clause (say when to use it: "Use when ...", "Run after ...", "on request")`,
    );
  const words = wordCount(parsed.body);
  const cap = frozen[skill.dir];
  if (cap !== undefined && words > cap)
    errors.push(`${skill.dir}: grew to ${words} words past its frozen ${cap}`);
  else if (cap === undefined && words > WORD_CAP)
    errors.push(`${skill.dir}: ${words} words, over the ${WORD_CAP} cap`);
  else if (words > WORD_TARGET)
    warnings.push(`${skill.dir}: ${words} words (target ${WORD_TARGET})`);
  return { errors, warnings };
}

/** Every rule a drafted SKILL.md must meet before it is installed. An empty array means valid. */
export function checkDraftText(text, { name }) {
  const path = `${name}/SKILL.md`;
  if (!/^---\r?\n/.test(text ?? "")) return [`${path}: frontmatter must start on line 1`];
  const parsed = parseSkill(text);
  const errors = checkFrontmatter({ path, name }, parsed);
  if (!parsed) return errors;
  if (!NAME_RE.test(name)) errors.push(`${path}: name "${name}" is not lower-case-hyphenated`);
  if (name.length > MAX_NAME_CHARS) errors.push(`${path}: name is over ${MAX_NAME_CHARS} chars`);
  const d = parsed.fields.description ?? "";
  if (d.length > MAX_DESCRIPTION_CHARS)
    errors.push(`${path}: description is over ${MAX_DESCRIPTION_CHARS} chars`);
  if (d && !hasTrigger(d))
    errors.push(`${path}: description has no trigger clause (open with "Use when ...")`);
  const words = wordCount(parsed.body);
  if (words === 0) errors.push(`${path}: body is empty`);
  else if (words > WORD_CAP)
    errors.push(`${path}: body is ${words} words, over the ${WORD_CAP} cap`);
  return errors;
}
