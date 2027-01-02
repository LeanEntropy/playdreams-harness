// Moves a project's edited TIERS table out of model-router.mjs into the `routing` section of
// .playdreams/config.json, so the router can be updated like any other harness file. install() runs
// it before it copies anything.
//
// It converts only what it can carry over exactly: the file differs from a KNOWN original inside the
// table alone, and every value is a plain model name. Anything else stays where it is.
//
// ORDER: config.json first, the router second. A stop in between leaves the edited router in place,
// so the next run finds it and repeats the step.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { CONFIG_REL, isModelName, isSection } from "./routing-config.mjs";

export const ROUTER_REL = ".playdreams/scripts/model-router.mjs";

// The four tables the harness has shipped in this form, by letter.
const DESIGN = ["brief", "gdd", "architecture", "art-direction", "reconcile"];
const DOCS = ["doc-update", "screenshot-review"];
const CHECKS = ["json-check", "file-audit"];
const table = (byModel) =>
  new Map(Object.entries(byModel).flatMap(([model, tasks]) => tasks.map((t) => [t, model])));
const TABLES = {
  a: table({
    opus: [...DESIGN, "plan", "implement", "review"],
    sonnet: ["research", ...DOCS],
    haiku: ["validation", ...CHECKS],
  }),
  b: table({
    opus: [...DESIGN, "plan", "implement", "review"],
    sonnet: ["research", "validation", ...DOCS],
    haiku: CHECKS,
  }),
  c: table({
    opus: [...DESIGN, "plan", "implement"],
    sonnet: ["review", "research", "validation", ...DOCS],
    haiku: CHECKS,
  }),
  d: table({
    opus: DESIGN,
    sonnet: ["implement", "review", ...DOCS],
    haiku: ["validation", ...CHECKS],
  }),
};

// Every shipped router: the hash of its text with the table's body taken out -> its table.
// routing-convert.test.mjs names the line to add when model-router.mjs changes.
export const KNOWN_ROUTERS = new Map(
  Object.entries({
    a57a0c6ad5fe06fa: "a",
    a7da45dd1a53a9c7: "a",
    "17658e0e6a0ad425": "a",
    a591072b6a64cd5d: "a",
    "52393d26b083319f": "a",
    "915692bf89dd6dea": "a",
    "179499552a8fae03": "a",
    "3c7d0641e45f3f9f": "b",
    "7cfa4a49d87962e9": "b",
    f79fcde7003216f4: "b",
    ca43d00080ad6c2d: "b",
    d76605abbc5161ea: "b",
    "4a7be89acd294325": "b",
    "1ca15c74705133ed": "b",
    "6da3be12bca4fee4": "c",
    "797b80358f76c1c8": "d",
    "49af8fdfeac1bc0b": "a",
  }),
);

const TABLE_RE = /^(export const TIERS = \{\n)([\s\S]*?)^(\};)$/m;
const TOKEN_RE = /\s+|\/\/[^\n]*|"([^"\\\n]*)"|'([^'\\\n]*)'|([A-Za-z_$][\w$]*)|([:,])|([\s\S])/g;

const normal = (text) =>
  String(text)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .trim();
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** The table's body -> Map(task -> model), or null when it holds more than plain text entries. */
function parseTable(body) {
  const tokens = [];
  for (const m of body.matchAll(TOKEN_RE)) {
    if (m[5] !== undefined) return null;
    if (m[4]) tokens.push({ mark: m[4] });
    else if (m[3]) tokens.push({ word: m[3] });
    else if (m[1] !== undefined || m[2] !== undefined) tokens.push({ text: m[1] ?? m[2] });
  }
  const out = new Map();
  for (let i = 0; i < tokens.length; i += 4) {
    const [key, colon, value, comma] = tokens.slice(i, i + 4);
    const task = key.text ?? key.word;
    // DEFAULT_REVIEW_TIER is set outside the table, so a known original proves it is "opus".
    const model = value?.text ?? (value?.word === "DEFAULT_REVIEW_TIER" ? "opus" : undefined);
    if (task === undefined || colon?.mark !== ":" || model === undefined) return null;
    if ((comma && comma.mark !== ",") || out.has(task)) return null;
    out.set(task, model);
  }
  return out;
}

/** -> { skeleton, entries } of a router's text; both null when it has no such table. */
export function readRouterTable(text) {
  const t = normal(text);
  const m = TABLE_RE.exec(t);
  if (!m) return { skeleton: null, entries: null };
  const rest = t.slice(0, m.index) + m[1] + m[3] + t.slice(m.index + m[0].length);
  return { skeleton: sha(rest), entries: parseTable(m[2]) };
}

/** What the project changed: { changes } (maybe empty) or { reason } it cannot be converted. */
export function tableChanges(ours, incoming) {
  const mine = readRouterTable(ours);
  const next = readRouterTable(incoming);
  if (!next.entries) return { reason: "this version ships no table to compare it with" };
  const original =
    TABLES[KNOWN_ROUTERS.get(mine.skeleton)] ??
    (mine.skeleton && mine.skeleton === next.skeleton ? next.entries : null);
  if (!original)
    return { reason: "the file differs from every shipped version outside the TIERS table" };
  if (!mine.entries) return { reason: "the TIERS table holds more than plain model names" };
  for (const task of original.keys())
    if (!mine.entries.has(task)) return { reason: `the TIERS table has no "${task}" entry` };
  const changes = {};
  for (const [task, model] of mine.entries) {
    if (original.get(task) === model) continue;
    if (!next.entries.has(task)) return { reason: `"${task}" is not a task type of this version` };
    if (!isModelName(model)) return { reason: `the value of "${task}" is not a model name` };
    changes[task] = model;
  }
  return { changes };
}

/** The settings text with `changes` under `routing`; a value already there wins.
 *  -> { text, moved, kept } | { reason } */
export function mergeIntoConfig(text, changes) {
  let config;
  try {
    config = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { reason: `${CONFIG_REL} is not valid JSON` };
  }
  const section = config?.routing ?? {};
  if (!isSection(config) || !isSection(section))
    return { reason: `${CONFIG_REL} or its \`routing\` section is damaged` };
  const moved = {};
  const kept = {};
  for (const [task, model] of Object.entries(changes)) {
    if (!Object.hasOwn(section, task)) moved[task] = model;
    else if (!isModelName(section[task]))
      return { reason: `\`routing.${task}\` in ${CONFIG_REL} is not a model name` };
    else if (section[task] !== model) kept[task] = { setting: section[task], table: model };
  }
  if (!Object.keys(moved).length) return { text, moved, kept };
  config.routing = { ...section, ...moved };
  const indent = /^[ \t]+(?=")/m.exec(text)?.[0] ?? "  ";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const out = JSON.stringify(config, null, indent).replaceAll("\n", () => eol);
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  return { text: `${bom}${out}${/\n\s*$/.test(text) ? eol : ""}`, moved, kept };
}

/** Whole or not at all: a stop during the write must not leave half a settings file. */
function replaceFile(fsLike, path, text) {
  if (typeof fsLike.renameSync !== "function") return fsLike.writeFileSync(path, text);
  const tmp = `${path}.routing-tmp`;
  fsLike.writeFileSync(tmp, text);
  return fsLike.renameSync(tmp, path);
}

/**
 * install()'s step, before it copies anything. Writes the settings file only; the copy loop then
 * replaces the router, with a backup of the project's file (lib/install-held-group.mjs). -> null (the
 * router is not edited), { converted: false, reason }, or
 * { converted: true, moved, kept, config: the new settings text, null when it did not change }.
 * `isStock(text)`: a shipped router, which the copy loop refreshes like any other file.
 */
export function convertRouterTable({ fsLike = nodeFs, sourceRoot, targetRoot, isStock, dryRun }) {
  const read = (root, rel) => {
    const p = nodePath.join(root, rel);
    return fsLike.existsSync(p) ? String(fsLike.readFileSync(p, "utf8")) : null;
  };
  const ours = read(targetRoot, ROUTER_REL);
  const incoming = read(sourceRoot, ROUTER_REL);
  if (ours === null || incoming === null || normal(ours) === normal(incoming) || isStock(ours))
    return null;
  const { changes, reason } = tableChanges(ours, incoming);
  if (reason) return { converted: false, reason };
  if (!Object.keys(changes).length) return { converted: true, moved: {}, kept: {}, config: null };
  const before = read(targetRoot, CONFIG_REL);
  if (before === null) return { converted: false, reason: `the project has no ${CONFIG_REL}` };
  const merged = mergeIntoConfig(before, changes);
  if (merged.reason) return { converted: false, reason: merged.reason };
  const config = merged.text === before ? null : merged.text;
  if (config !== null && !dryRun)
    replaceFile(fsLike, nodePath.join(targetRoot, CONFIG_REL), config);
  return { converted: true, moved: merged.moved, kept: merged.kept, config };
}

/** --adopt-all replaces config.json; the project's `routing` section and its host stay in the new one. */
export function keepRouting(incoming, ours) {
  try {
    const { routing, host } = JSON.parse(String(ours).replace(/^\uFEFF/, ""));
    if (!isSection(routing) && !host) return incoming;
    const next = {
      ...JSON.parse(String(incoming)),
      ...(isSection(routing) ? { routing } : {}),
      ...(host ? { host } : {}),
    };
    return `${JSON.stringify(next, null, 2)}\n`;
  } catch {
    return incoming;
  }
}

/** What install() prints. `replaced`: --adopt-all, which replaces the file after a backup. */
export function routerConversionLines(r, { dryRun = false, replaced = false } = {}) {
  if (!r) return [];
  if (!r.converted)
    return [
      `[install] the model choice in your ${ROUTER_REL} could not be moved to ${CONFIG_REL}: ${r.reason}.`,
      `  ${replaced ? "--adopt-all replaces the file after a backup" : "Your edits stay in the file"}. To move them by hand: "routing": { "<task>": "<model>" } in ${CONFIG_REL}.`,
    ];
  const moved = Object.entries(r.moved).map(([t, m]) => `${t} = ${m}`);
  const kept = Object.entries(r.kept).map(([t, k]) => `${t} = ${k.setting} (not ${k.table})`);
  const out = [];
  if (moved.length)
    out.push(
      `[install] ${dryRun ? "would move" : "moved"} your model choice from ${ROUTER_REL} to "routing" in ${CONFIG_REL}: ${moved.join(", ")}`,
    );
  if (kept.length)
    out.push(
      `[install] "routing" in ${CONFIG_REL} already sets a model, so your setting stays: ${kept.join(", ")}`,
    );
  return out;
}
