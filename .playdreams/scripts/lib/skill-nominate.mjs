// skill-nominate — the OWNER-RUN path that sends a local project skill's full text to the harness
// developer, as a `skill-nomination` attachment on one `tool-gap` insight (plan D9). The text is
// anonymised whole (lib/skill-anonymize.mjs) and sent only when the leak check finds nothing left in
// the name, the description or the body; a nomination never enters the shared store by itself —
// the developer authors the shipped skill from it. Nothing is written before the insight is
// appended, and a re-send of unchanged content is a no-op (the NOMINATIONS ledger, then the
// insight fingerprint).
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { appendInsight } from "../harness-insights.mjs";
import { cachedLeakInventory, findLeak } from "../lesson-leak.mjs";
import { anonymizeSkill, MAX_NOMINATION_BYTES, nominatedName } from "./skill-anonymize.mjs";
import { checkDraftText } from "./skill-check.mjs";
import { LOCAL_PREFIX, listCanonicalSkills, parseSkill } from "./skills.mjs";

export const NOMINATIONS = ".playdreams/var/lessons/skill-nominations.jsonl";

const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const refuse = (why) => new Error(`nomination refused: ${why}`);

function readNominations(root, fsLike) {
  try {
    return fsLike
      .readFileSync(join(root, NOMINATIONS), "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function withName(text, name) {
  return text.replace(/^(---\n[\s\S]*?^)name:[^\n]*$/m, (_, head) => `${head}name: ${name}`);
}

/** `{status: "sent"|"unchanged", name, sha256, fingerprint}`; every refusal throws, sending nothing. */
export function nominateSkill(
  root,
  localName,
  {
    fsLike = nodeFs,
    now = () => new Date().toISOString(),
    append = (rec) => appendInsight(rec, { fsLike, root }),
    anonymize = anonymizeSkill,
    inventory,
  } = {},
) {
  const skill = String(localName).startsWith(LOCAL_PREFIX)
    ? listCanonicalSkills(root).find((s) => s.local && s.name === localName)
    : null;
  if (!skill) throw refuse(`"${localName}" is not a local- project skill`);
  const inv = inventory ?? cachedLeakInventory(root, { fsLike });
  const raw = fsLike.readFileSync(join(root, skill.path), "utf8").replace(/\r\n?/g, "\n");
  const anon = anonymize(raw, inv.tokens).text;
  const name = nominatedName(localName, inv.tokens, anon);
  const text = withName(anon, name);
  if (inv.truncated) {
    const e = new Error(
      `nomination unverifiable: the leak inventory is truncated at ${inv.fileCount} files; nothing was sent`,
    );
    e.unverifiable = true;
    throw e;
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_NOMINATION_BYTES)
    throw refuse(
      `the anonymised SKILL.md is ${bytes} bytes, over the ${MAX_NOMINATION_BYTES}-byte cap`,
    );
  const errors = checkDraftText(text, { name });
  if (errors.length) throw refuse(`the anonymised skill is invalid:\n  ${errors.join("\n  ")}`);
  const parsed = parseSkill(text);
  const description = parsed.fields.description ?? "";
  for (const [field, value] of [
    ["name", name],
    ["description", description],
    ["body", parsed.body],
  ]) {
    const hit = findLeak(value, inv.tokens);
    if (hit) throw refuse(`the ${field} names project content (${hit.kind})`);
  }
  const digest = sha256(text);
  const prior = readNominations(root, fsLike).find((r) => r.sha256 === digest);
  if (prior) return { status: "unchanged", name, sha256: digest, fingerprint: prior.fingerprint };
  const r = append({
    category: "tool-gap",
    severity: "minor",
    scope: "any-project",
    observation: `skill nomination ${name} sha256:${digest.slice(0, 12)}`,
    suggestion: description,
    attachment: { kind: "skill-nomination", name, sha256: digest, bytes, body: text },
  });
  const row = { local: localName, name, sha256: digest, fingerprint: r.fingerprint, at: now() };
  const p = join(root, NOMINATIONS);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.appendFileSync(p, `${JSON.stringify(row)}\n`);
  return { status: "sent", name, sha256: digest, fingerprint: r.fingerprint };
}
