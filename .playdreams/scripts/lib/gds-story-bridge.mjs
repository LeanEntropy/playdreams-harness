// The GDS production half (epics/stories, sprint, dev-story, code-review) is RETIRED (plan 8.3):
// every build runs /write-plan -> /execute-plan. A project that updates with a story still in flight
// must not lose it, so this BRIDGES each unfinished legacy story into a native plan the loop can run:
// the story's unchecked tasks become plan tasks, its acceptance criteria and finished tasks become
// the plan's global constraints.
//
// Non-destructive by construction: it never edits, moves or deletes a story file or a
// sprint-status.yaml, and never overwrites a plan it wrote before. So a downgrade (which re-ships the
// GDS workflows and the old routing) resumes the story exactly where it was.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";

// The vendored workflow dirs that stop shipping (manifest excludeDirectories + removeIfPresent).
export const RETIRED_GDS_WORKFLOWS = Object.freeze([
  "_bmad/gds/workflows/3-technical/gds-create-epics-and-stories",
  "_bmad/gds/workflows/4-production/gds-create-story",
  "_bmad/gds/workflows/4-production/gds-dev-story",
  "_bmad/gds/workflows/4-production/gds-code-review",
  "_bmad/gds/workflows/4-production/gds-sprint-planning",
  "_bmad/gds/workflows/4-production/gds-sprint-status",
  "_bmad/gds/workflows/4-production/gds-correct-course",
  "_bmad/gds/workflows/4-production/gds-retrospective",
]);
export const RETIRED_GDS_SKILLS = Object.freeze(
  RETIRED_GDS_WORKFLOWS.map((p) => nodePath.posix.basename(p)),
);

export const IN_FLIGHT = new Set(["ready-for-dev", "in-progress", "review"]);
export const PLANS_DIR = "docs/plans";
export const planRel = (key) => `${PLANS_DIR}/gds-bridge-${key}.md`;

// Where GDS put story files: its default output, plus the doc folders projects pointed it at.
const SEARCH_ROOTS = ["_bmad-output", "docs"];
const MAX_DEPTH = 3;
const SKIP = new Set(["node_modules", ".git", "plans", "features"]);

function walk(fs, abs, depth, out) {
  if (depth > MAX_DEPTH) return;
  let names;
  try {
    names = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of names) {
    const p = nodePath.join(abs, d.name);
    if (d.isDirectory()) {
      if (!SKIP.has(d.name)) walk(fs, p, depth + 1, out);
    } else if (d.name.endsWith(".md") || d.name === "sprint-status.yaml") out.push(p);
  }
}

/** `development_status:` entries of a sprint-status.yaml -> Map(key -> status). */
export function parseSprintStatus(text) {
  const map = new Map();
  let inBlock = false;
  for (const raw of String(text).split(/\r?\n/)) {
    if (/^development_status:\s*$/.test(raw)) {
      inBlock = true;
      continue;
    }
    if (!inBlock) continue;
    if (/^\S/.test(raw)) break;
    const m = /^\s+([\w.-]+):\s*([\w-]+)\s*(?:#.*)?$/.exec(raw);
    if (m) map.set(m[1], m[2]);
  }
  return map;
}

/** A GDS story file -> { title, status, acceptance, tasks:[{text, done, subtasks:[{text,done}]}] } or null. */
export function parseStory(text) {
  const lines = String(text).split(/\r?\n/);
  const status = lines.map((l) => /^Status:\s*([\w-]+)/.exec(l)?.[1]).find(Boolean);
  const tasksAt = lines.findIndex((l) => /^##\s+Tasks\s*\/\s*Subtasks/i.test(l));
  if (!status || tasksAt === -1) return null;
  const title = (lines.find((l) => /^#\s+/.test(l)) ?? "").replace(/^#\s+/, "").trim();
  const sectionAfter = (at) => {
    const end = lines.findIndex((l, i) => i > at && /^##\s/.test(l));
    return lines.slice(at + 1, end === -1 ? lines.length : end);
  };
  const acAt = lines.findIndex((l) => /^##\s+Acceptance Criteria/i.test(l));
  const acceptance = acAt === -1 ? "" : sectionAfter(acAt).join("\n").trim();
  const tasks = [];
  for (const l of sectionAfter(tasksAt)) {
    const m = /^(\s*)- \[([ xX])\]\s+(.*\S)\s*$/.exec(l);
    if (!m) continue;
    const item = { text: m[3], done: m[2] !== " " };
    if (m[1].length === 0) tasks.push({ ...item, subtasks: [] });
    else if (tasks.length) tasks.at(-1).subtasks.push(item);
  }
  return { title, status, acceptance, tasks };
}

/** Every legacy story still in flight under `root`: [{ key, rel, status, story }]. Never throws. */
export function findLegacyStories(root, fs = nodeFs) {
  const files = [];
  for (const r of SEARCH_ROOTS) walk(fs, nodePath.join(root, r), 0, files);
  const sprint = new Map();
  for (const f of files.filter((p) => p.endsWith("sprint-status.yaml"))) {
    try {
      for (const [k, v] of parseSprintStatus(fs.readFileSync(f, "utf8"))) sprint.set(k, v);
    } catch {}
  }
  const out = [];
  for (const f of files.filter((p) => p.endsWith(".md"))) {
    let story;
    try {
      story = parseStory(fs.readFileSync(f, "utf8"));
    } catch {
      continue;
    }
    if (!story) continue;
    const key = nodePath.basename(f, ".md");
    const status = sprint.get(key) ?? story.status;
    if (!IN_FLIGHT.has(status)) continue;
    out.push({ key, rel: nodePath.relative(root, f).replaceAll("\\", "/"), status, story });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key) || a.rel.localeCompare(b.rel));
}

// Every bridge plan names its source story and ends with a completion marker, so a rerun can tell a
// finished plan for THIS story from a truncated write or another story's plan (review fix #10).
const SOURCE_RE = /<!-- gds-bridge source: (.+?) -->/;
const END_MARK = "<!-- gds-bridge: complete -->";

/** Why an existing plan file cannot stand for the story at `rel` (null = it can). Pure. */
export function planProblem(text, rel) {
  const src = SOURCE_RE.exec(String(text ?? ""))?.[1];
  if (!src)
    return "it carries no gds-bridge source marker (an interrupted write, or not a bridge plan)";
  if (src !== rel) return `it was written for another story (${src})`;
  if (!String(text).trimEnd().endsWith(END_MARK))
    return "it is incomplete (no completion marker: the write was interrupted)";
  return null;
}

/** The native plan for one in-flight story (pure). */
export function renderBridgePlan({ key, rel, status, story }, date) {
  const done = story.tasks.filter((t) => t.done);
  const open = story.tasks.filter((t) => !t.done || t.subtasks.some((s) => !s.done));
  const L = [
    `# Plan: ${story.title || key} (bridged from GDS story ${key})`,
    "",
    `<!-- gds-bridge source: ${rel} -->`,
    "",
    `> Written by \`migrations/gds-stories.mjs\` on ${date}: the GDS production half is retired, so`,
    `> this story (status \`${status}\`) finishes through \`/execute-plan\`. The story file \`${rel}\``,
    "> and any sprint-status.yaml are untouched; a harness downgrade resumes the story on the GDS path.",
    "",
    "## Global Constraints",
    "",
    `- Source story: \`${rel}\`. Read its Dev Notes before coding; its acceptance criteria bind.`,
    "- Tick each finished task in the story file too, so a downgrade sees the same progress.",
  ];
  if (story.acceptance)
    L.push("- Acceptance criteria (verbatim from the story):", "", story.acceptance);
  if (done.length) L.push("", "- Already done in the story:", ...done.map((t) => `  - ${t.text}`));
  L.push("");
  const tasks = open.length
    ? open.map((t) => ({
        title: t.text,
        body: t.subtasks.map((s) => `- [${s.done ? "x" : " "}] ${s.text}`),
      }))
    : [
        {
          title: "Re-verify every acceptance criterion and close the story",
          body: [
            `- The story reached \`${status}\` with every task ticked; prove each AC with its test.`,
          ],
        },
      ];
  for (const [i, t] of tasks.entries()) L.push(`## Task ${i + 1}: ${t.title}`, "", ...t.body, "");
  L.push(END_MARK, "");
  return L.join("\n");
}

const readOrNull = (fs, p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

/**
 * Plan path per story (review fix #11). A unique basename keeps `gds-bridge-<key>.md`; stories that
 * share a basename each get a source-path hash suffix — except one whose plain plan already names it.
 */
export function planPaths(root, stories, fs = nodeFs) {
  const byKey = new Map();
  for (const s of stories) byKey.set(s.key, [...(byKey.get(s.key) ?? []), s]);
  return stories.map((s) => {
    const group = byKey.get(s.key);
    if (group.length === 1) return { plan: planRel(s.key), collision: null };
    const plain = readOrNull(fs, nodePath.join(root, planRel(s.key)));
    const owns = plain != null && SOURCE_RE.exec(plain)?.[1] === s.rel;
    const hash = createHash("sha1").update(s.rel).digest("hex").slice(0, 8);
    return {
      plan: owns ? planRel(s.key) : planRel(`${s.key}-${hash}`),
      collision: group.map((g) => g.rel),
    };
  });
}

// Publish atomically: a crash mid-write leaves a temp file, never a truncated plan at the final path.
function writeAtomic(fs, abs, text) {
  fs.mkdirSync(nodePath.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, abs);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw e;
  }
}

/**
 * Bridge every in-flight story. `write: false` only reports.
 * -> [{ key, source, status, plan, exists, created, valid, problem, collision }]. Never overwrites an
 * existing plan (idempotent); an existing plan that is incomplete or another story's is `valid: false`
 * with the problem named, so the caller gives recovery steps instead of "run it".
 */
export function bridgeLegacyStories(root, { fs = nodeFs, write = true, date } = {}) {
  const day = date ?? new Date().toISOString().slice(0, 10);
  const stories = findLegacyStories(root, fs);
  const paths = planPaths(root, stories, fs);
  return stories.map((s, i) => {
    const { plan, collision } = paths[i];
    const abs = nodePath.join(root, plan);
    const row = { key: s.key, source: s.rel, status: s.status, plan, collision };
    const existing = readOrNull(fs, abs);
    if (existing != null) {
      const problem = planProblem(existing, s.rel);
      return { ...row, exists: true, created: false, valid: !problem, problem };
    }
    if (!write) return { ...row, exists: false, created: false, valid: false, problem: null };
    writeAtomic(fs, abs, renderBridgePlan(s, day));
    return { ...row, exists: true, created: true, valid: true, problem: null };
  });
}
