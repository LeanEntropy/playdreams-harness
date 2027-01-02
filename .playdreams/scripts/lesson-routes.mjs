// WHERE A LESSON LIVES — role-scoped, beside the artifact it is about, never one global build log.
// Each lesson `role` maps to exactly ONE destination + ONE owner (single-writer ownership: an art
// lesson must never land in the architect's context). The map is registry DATA (roles.json), and a
// test pins it to the ownership classifier: a route naming a file the classifier assigns to a
// different owner fails. Pure — no fs of its own (the registry is one memoized read), no CLI. The rendering of a candidate into its destination lives here too, so the
// diff `lesson-propose.mjs add` prints is byte-identical to what `approve` later writes.
import { installedAdapters } from "./lib/editor-bridge.mjs";
import { memoryEntryFor } from "./lib/lesson-entry.mjs";
import { gapAuthorDirsByRole, lessonRoutes, ownerClasses } from "./lib/roles-derive.mjs";
import { canonicalServer } from "./mcp-classes.mjs";

export { LOG_PREAMBLE, renderLogEntry, renderMetaLine } from "./lib/memory-frozen.mjs";

export const ROLES = Object.keys(lessonRoutes());
// The human always may approve, whoever owns the destination.
export const HUMAN_APPROVERS = ["user", "director"];

// kind: "project-memory" (one entry, lib/agent-memory.mjs) | "memory-gotcha" (a bullet under MEMORY.md's gotchas
// section, through the bounded write) | "insights-queue" (an appendInsight into the harness
// queue — the orchestrator single-writes it, so a harness lesson is applied by the CLI, never by
// Civi/Jen/Dani). `test` is the targeted test the approve step runs (execFileSync, reported).
export const LESSON_ROUTES = lessonRoutes(); // from the registry (lib/roles-derive.mjs)

// What ownership.mjs classifyPath may return for each owner's destination. `shared` is "no persona
// owns it" — correct for the orchestrator's queue and for MEMORY.md, which the architect/impl
// track appends to and no persona single-writes.
export const OWNER_CLASSES = ownerClasses();

export const DEFAULT_INSIGHT_CATEGORY = "friction";

// ── skill-gap proposals (skill-gap-detect.mjs / skill-gap.mjs) ─────────────────────────────
// WHO WOULD OWN THE MISSING CAPABILITY. A gap is detected against an MCP server (or the local
// knowledge inventory), and the server already says whose knowledge was missing: recipes and
// blueprints are engineering, the design KB is Civi's, assets/Figma are Jen's. Data, so the
// mapping is one table a test can enumerate rather than a paragraph an agent has to remember.
// An editor bridge's owner is its adapter's `owner` (lib/editor-bridge.mjs), never a name here.
export const GAP_ROLE_BY_SERVER = {
  "pd-godot-engineering": "architect",
  ...Object.fromEntries(
    installedAdapters()
      .filter((a) => typeof a.owner === "string")
      .map((a) => [a.server, a.owner]),
  ),
  "pd-game-design-knowledge": "civi",
  "pd-asset-bank": "jen",
  "framelink-figma": "jen",
  figma: "jen",
  "plugin-figma-figma": "jen",
  context7: "harness",
  "pd-code-templates": "architect",
};
// A tool whose SUBJECT overrides its server's default owner. Store/growth knowledge is Dani's
// wherever it is served from; the harness's own scripts and hooks are the orchestrator's.
export const GAP_ROLE_BY_TOOL = [
  [/store|listing|aso|growth|campaign/i, "dani"],
  [/^harness|script|hook/i, "harness"],
];
// A gap with no server at all (a local skill/extension the inventory does not have) is harness-side.
export const GAP_DEFAULT_ROLE = "harness";

export function gapRoleFor(server, tool = "") {
  for (const [re, role] of GAP_ROLE_BY_TOOL) if (re.test(String(tool))) return role;
  return GAP_ROLE_BY_SERVER[canonicalServer(server)] ?? GAP_DEFAULT_ROLE;
}

/** The owner who may approve a gap of this role — the same owner the lesson routes use. */
export function gapOwnerFor(role) {
  return routeFor(role).owner;
}

// WHERE AN APPROVED GAP MAY BE AUTHORED. `.agents/skills/` is generated and hand-edits are hook-blocked,
// so the only legal destination for a new skill is the CANONICAL layer; agent-extensions joins the
// three projected trees because a doctrine deep-dive is as valid an answer to a gap as a skill.
export const AUTHOR_DIRS = [
  ".playdreams/skills",
  ".playdreams/contexts",
  ".playdreams/personas",
  ".playdreams/agent-extensions",
];

export function isAuthorableCanonicalPath(rel) {
  const p = String(rel ?? "").replace(/\\/g, "/");
  return AUTHOR_DIRS.some((d) => p.startsWith(`${d}/`));
}

// WHERE EACH ROLE'S GAP MAY BE CLOSED. A persona's own knowledge lives under its persona dir; a
// skill or an agent-extension deep-dive is legal for everyone; engineering contexts are the
// architect's. `close` refuses a file outside the role's dirs — the target is bound to the role.
export const GAP_AUTHOR_DIRS_BY_ROLE = gapAuthorDirsByRole();

export function isAuthorableForRole(rel, role) {
  const p = String(rel ?? "").replace(/\\/g, "/");
  const dirs = GAP_AUTHOR_DIRS_BY_ROLE[role] ?? AUTHOR_DIRS;
  return dirs.some((d) => p.startsWith(`${d}/`));
}

/** A candidate for a human: metadata lines, then the lesson as a QUOTED block — never bare. */
export function showCandidate(c) {
  const quoted = String(c.lesson)
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return [
    `${c.id}  [${c.status}]  role=${c.role}  owner=${c.owner}  scope=${c.scope}`,
    `destination: ${c.destination}`,
    `event: ${c.event}`,
    `proposed: ${c.proposedAt}${c.session ? `  session=${c.session}` : ""}`,
    ...(c.status === "applied" ? [`applied: ${c.appliedAt} by ${c.appliedBy}`] : []),
    ...(c.status === "rejected"
      ? [`rejected: ${c.rejectedAt} by ${c.rejectedBy || "?"} — ${c.reason}`]
      : []),
    "lesson (quoted, verbatim):",
    quoted,
    `evidence: ${c.evidence.join("; ")}`,
  ].join("\n");
}

export function routeFor(role) {
  const r = LESSON_ROUTES[role];
  if (!r) throw new Error(`unknown lesson role "${role}" (one of: ${ROLES.join(", ")})`);
  return { role, ...r };
}

export function defaultScope(role) {
  return role === "harness" ? "any-project" : "this-project";
}

/** Approval is the owner's, or the human's. Anyone else is refused. */
export function mayApprove(route, by) {
  const who = String(by ?? "")
    .trim()
    .toLowerCase();
  return !!who && (who === route.owner || HUMAN_APPROVERS.includes(who));
}

/** Only these trees are projected into .agents/skills/ — the projection rebuild runs for them alone. */
export function isCanonicalDestination(rel) {
  return /^\.playdreams\/(skills|contexts|personas)\//.test(String(rel).replace(/\\/g, "/"));
}

const oneLine = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** One bullet: MEMORY.md is budgeted per ENTRY line, so a gotcha is exactly one line. */
export function renderGotchaBullet(c) {
  return `- ${oneLine(c.lesson)} (lesson ${c.id}; event ${c.event}; evidence: ${c.evidence.map(oneLine).join(", ")})`;
}

function insertGotcha(route, c, existing) {
  const bullet = renderGotchaBullet(c);
  const lines = existing ? existing.split("\n") : [];
  const at = lines.findIndex((l) => l.trim() === route.section);
  if (at < 0) {
    const base = existing ? existing.replace(/\n*$/, "\n\n") : "";
    return `${base}${route.section}\n\n${bullet}\n`;
  }
  let end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  if (end < 0) end = lines.length;
  const section = lines.slice(at + 1, end);
  while (section.length && section[section.length - 1].trim() === "") section.pop();
  return [...lines.slice(0, at + 1), ...section, bullet, "", ...lines.slice(end)].join("\n");
}

/** The insight record a harness-routed lesson becomes (appendInsight adds ts/project/fingerprint). */
export function insightFor(c) {
  return {
    category: c.category || DEFAULT_INSIGHT_CATEGORY,
    observation: oneLine(c.lesson),
    suggestion: "",
    severity: "info",
    scope: c.scope,
  };
}

/**
 * What approval would write. For file kinds: `{ before, after }` (full contents); for the
 * insights queue: `{ insight, command }` — the queue's own writer does the append.
 */
export function renderInsert(route, c, existing = "") {
  if (route.kind === "project-memory") {
    const { kind, rule, reason, proof } = memoryEntryFor(route, c);
    return {
      before: existing,
      after: `${existing}${JSON.stringify({ kind, rule, reason, proof })}\n`,
    };
  }
  if (route.kind === "memory-gotcha")
    return { before: existing, after: insertGotcha(route, c, existing) };
  const insight = insightFor(c);
  const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
  return {
    insight,
    command: `node .playdreams/scripts/harness-insights.mjs ${insight.category} ${q(insight.observation)} "" info --scope ${insight.scope}`,
  };
}

/**
 * A minimal unified-style diff of an INSERT (and, for a bounded write, the entries it dropped):
 * common prefix/suffix lines are context, the middle is `-`/`+`. Never elides the change.
 */
export function renderDiff(rel, before, after, { context = 2 } = {}) {
  const a = before ? before.split("\n") : [];
  const b = after.split("\n");
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  )
    suf++;
  const out = [`--- ${rel}${before ? "" : " (new file)"}`, `+++ ${rel}`];
  for (const l of b.slice(Math.max(0, pre - context), pre)) out.push(` ${l}`);
  for (const l of a.slice(pre, a.length - suf)) out.push(`-${l}`);
  for (const l of b.slice(pre, b.length - suf)) out.push(`+${l}`);
  for (const l of b.slice(b.length - suf, b.length - suf + context)) out.push(` ${l}`);
  return out.join("\n");
}
