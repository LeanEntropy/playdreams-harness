import "./lib/script-run.mjs";
// pattern-check — the decidable half of "copy the pattern, not the pixels".
//
//   screen  a per-screen UI pattern spec (.playdreams/var/jen/ui-patterns/<screen>.json, schema
//           ui-schemas/ui-pattern-schema.json, the field names of a pd-gdk flow screen):
//           schema-valid, then a layout, hierarchy >= 2 reads, loading/empty/error each decided and
//           no state twice (required -> the element ids that show it; n/a -> why), >= 1 entry and
//           exit, a note for any monetization hook, >= 1 borrowed AND >= 1 must-differ item, and
//           >= 1 source whose path is an existing image (visuals first). With --vocabulary <json>
//           (a saved gdk_list_ui_patterns or gdk_get_screen_flows answer, read through
//           lib/gdk-screen-flows.mjs) every patterns[] id must be a live pattern; without one, or
//           when the tool is not served yet, that check is skipped and said so.
//   board   a competitor-study board dir (.playdreams/var/<owner>/refs/<study>/): patterns.md has
//           Competitors (3-5, each "- <slug> — <Name> (<n> screens)" with <n> images in <slug>/),
//           Table stakes (each cited by more than half the competitors), Edge features (each cited
//           by fewer than all), Common weaknesses (each cited), and a Saturation line whose screen
//           total equals the images on the board; CREDITS.md names every competitor.
//
//   node .playdreams/scripts/pattern-check.mjs screen <spec.json>... [--root <dir>] [--vocabulary <json>] [--json]
//   node .playdreams/scripts/pattern-check.mjs board <dir>... [--json]
// exit: 0 pass · 1 fail · 2 unverifiable (bad usage, unreadable input) · 3 an input absent
import nodeFs from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./entrypoint.mjs";
import { readUiPatterns } from "./lib/gdk-screen-flows.mjs";
import { EXIT, MARK } from "./verdict.mjs";
import { validateNode } from "./vfx-validate.mjs";

export const PATTERN_SCHEMA_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "ui-schemas",
  "ui-pattern-schema.json",
);
export const PATTERNS_DIR = ".playdreams/var/jen/ui-patterns";
export const BOARD_SECTIONS = Object.freeze([
  "Competitors",
  "Table stakes",
  "Edge features",
  "Common weaknesses",
  "Saturation",
]);
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
const filled = (s) => typeof s === "string" && s.trim().length > 0;
const DECIDED_STATES = ["loading", "empty", "error"];

/** One parsed pattern spec -> error strings ([] = pass). `vocabulary`: string[] | null. */
export function checkPatternSpec(
  spec,
  schema,
  { root = ".", fsLike = nodeFs, vocabulary = null } = {},
) {
  const errors = validateNode(spec, schema, schema, "", []);
  if (errors.length) return errors;
  if (!filled(spec.layout)) errors.push("layout: describe the zones in a sentence or two");
  if (spec.hierarchy.filter(filled).length < 2)
    errors.push("hierarchy: name at least two reads in order (primary first)");
  const seen = new Set();
  for (const st of spec.states) {
    if (seen.has(st.id)) errors.push(`states: "${st.id}" is listed twice`);
    seen.add(st.id);
    if (st.need === "required" && !(st.elements ?? []).some(filled))
      errors.push(`states.${st.id}: required, so list the element ids that show it`);
    if (st.need === "n/a" && !filled(st.why)) errors.push(`states.${st.id}: n/a needs a why`);
  }
  for (const id of DECIDED_STATES)
    if (!seen.has(id))
      errors.push(`states: decide "${id}" (required with elements, or n/a with why)`);
  if (!spec.entry.length) errors.push("entry: name at least one way in");
  if (!spec.exit.length) errors.push("exit: name at least one way out");
  const hook = spec.monetization_hook;
  if (hook.type !== "none" && !filled(hook.note))
    errors.push(`monetization_hook.note: a ${hook.type} hook needs where and how it appears`);
  const pnp = spec.pattern_not_pixels;
  if (!pnp.borrowed.some(filled)) errors.push("pattern_not_pixels.borrowed: name what is borrowed");
  if (!pnp.must_differ.some(filled))
    errors.push("pattern_not_pixels.must_differ: name what must differ from the sources");
  if (!spec.sources.length)
    errors.push("sources: cite at least one reference screen you opened (visuals first)");
  for (const s of spec.sources) {
    if (!IMAGE_EXT.test(s.path)) errors.push(`sources: "${s.path}" is not an image file`);
    else if (!fsLike.existsSync(isAbsolute(s.path) ? s.path : join(root, s.path)))
      errors.push(`sources: "${s.path}" does not exist under ${root}`);
  }
  if (vocabulary) {
    const known = new Set(vocabulary);
    for (const id of (spec.patterns ?? []).filter(filled))
      if (!known.has(id))
        errors.push(
          `patterns: "${id}" is not a live pd-gdk UI pattern (renamed? gdk_get_ui_pattern shows deprecated_by)`,
        );
  }
  return errors;
}

/** patterns.md text -> { sections: {name: lines[]}, competitors: [{slug, name, screens}] } */
export function parsePatternsMd(text) {
  const sections = {};
  let cur = null;
  for (const raw of String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")) {
    const h = /^##\s+(.+?)\s*$/.exec(raw);
    if (h) {
      cur = h[1];
      sections[cur] = [];
    } else if (cur && raw.trim()) sections[cur].push(raw.trim());
  }
  const competitors = [];
  for (const l of sections.Competitors ?? []) {
    const m = /^-\s+([a-z0-9][a-z0-9-]*)\s+—\s+(.+?)\s+\((\d+)\s+screens?\)$/.exec(l);
    if (m) competitors.push({ slug: m[1], name: m[2], screens: Number(m[3]) });
  }
  return { sections, competitors };
}

const bullets = (lines) => (lines ?? []).filter((l) => l.startsWith("- "));
const cites = (line) => {
  const m = /\[([a-z0-9, -]+)\]\s*$/.exec(line);
  return m
    ? m[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
};

/** A board dir -> error strings ([] = pass). */
export function checkBoard(dir, { fsLike = nodeFs } = {}) {
  const errors = [];
  const md = join(dir, "patterns.md");
  if (!fsLike.existsSync(md)) return [`${md}: missing`];
  const { sections, competitors } = parsePatternsMd(fsLike.readFileSync(md, "utf8"));
  for (const s of BOARD_SECTIONS)
    if (!(s in sections)) errors.push(`patterns.md: missing section "## ${s}"`);
  const n = competitors.length;
  if (n < 3 || n > 5) errors.push(`Competitors: study 3 to 5 competitors, found ${n}`);
  let images = 0;
  for (const c of competitors) {
    const cdir = join(dir, c.slug);
    const files = fsLike.existsSync(cdir)
      ? fsLike.readdirSync(cdir).filter((f) => IMAGE_EXT.test(f))
      : [];
    images += files.length;
    if (files.length !== c.screens)
      errors.push(
        `Competitors: ${c.slug} claims ${c.screens} screens, ${c.slug}/ holds ${files.length} images`,
      );
  }
  const slugs = new Set(competitors.map((c) => c.slug));
  const rule = (section, ok, want) => {
    const items = bullets(sections[section]);
    if (!items.length) errors.push(`${section}: at least one item`);
    for (const item of items) {
      const cited = cites(item);
      const unknown = cited.filter((s) => !slugs.has(s));
      if (unknown.length) errors.push(`${section}: "${item}" cites unknown ${unknown.join(", ")}`);
      if (!ok(new Set(cited).size)) errors.push(`${section}: "${item}" ${want}`);
    }
  };
  rule("Table stakes", (k) => k > n / 2, "must be seen in more than half the competitors");
  rule("Edge features", (k) => k >= 1 && k < n, "must be seen in at least one but not all");
  rule("Common weaknesses", (k) => k >= 1, "must cite the competitors it was seen in");
  const sat = (sections.Saturation ?? [])
    .map((l) => /stopped after (\d+) screens?; the last (\d+) changed no conclusion/i.exec(l))
    .find(Boolean);
  if (!sat)
    errors.push('Saturation: "Stopped after <N> screens; the last <K> changed no conclusion."');
  else if (Number(sat[1]) !== images)
    errors.push(`Saturation: says ${sat[1]} screens, the board holds ${images}`);
  else if (Number(sat[2]) < 1) errors.push("Saturation: the last K must be at least 1");
  const credits = join(dir, "CREDITS.md");
  if (!fsLike.existsSync(credits)) errors.push(`${credits}: missing`);
  else {
    const text = fsLike.readFileSync(credits, "utf8");
    for (const c of competitors)
      if (!text.includes(c.slug)) errors.push(`CREDITS.md: does not name ${c.slug}`);
  }
  return errors;
}

function readJson(p, fsLike) {
  try {
    return { value: JSON.parse(fsLike.readFileSync(p, "utf8")) };
  } catch (e) {
    return { why: e.message };
  }
}

export function main(argv, { log = console.log, fsLike = nodeFs } = {}) {
  const [mode, ...rest] = argv;
  const json = rest.includes("--json");
  const flag = (name) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const valued = new Set(["--root", "--vocabulary"]);
  const inputs = rest.filter((a, i) => !a.startsWith("--") && !valued.has(rest[i - 1]));
  if (!["screen", "board"].includes(mode) || !inputs.length) {
    log(
      "usage: pattern-check.mjs screen <spec.json>... [--root <dir>] [--vocabulary <json>] | board <dir>...  [--json]",
    );
    return EXIT.unverifiable;
  }
  const absent = [...inputs, flag("vocabulary")].filter((p) => p && !fsLike.existsSync(p));
  if (absent.length) {
    log(`${MARK.absent} ${mode}: input not found: ${absent.join(", ")}`);
    return EXIT.absent;
  }
  let vocabulary = null;
  let vocabNote = "vocabulary: none given — patterns[] check skipped";
  const vpath = flag("vocabulary");
  if (vpath) {
    const read = readUiPatterns(fsLike.readFileSync(vpath, "utf8"));
    vocabulary = read.status === "ok" ? read.ids : null;
    vocabNote = vocabulary
      ? `vocabulary: ${vocabulary.length} live patterns from ${vpath}`
      : `vocabulary: ${vpath} carries none (${read.reason ?? read.code ?? read.why}) — patterns[] check skipped`;
  }
  const results = inputs.map((p) => {
    if (mode === "board") return { path: p, errors: checkBoard(p, { fsLike }) };
    const spec = readJson(p, fsLike);
    if (spec.value === undefined) return { path: p, unreadable: spec.why, errors: [] };
    const schema = JSON.parse(nodeFs.readFileSync(PATTERN_SCHEMA_PATH, "utf8"));
    const errors = checkPatternSpec(spec.value, schema, {
      root: flag("root") ?? ".",
      fsLike,
      vocabulary,
    });
    return { path: p, errors };
  });
  const statusOf = (r) => (r.unreadable ? "unverifiable" : r.errors.length ? "fail" : "pass");
  if (json)
    log(
      JSON.stringify(
        { mode, vocabulary: mode === "screen" ? vocabNote : undefined, results },
        null,
        2,
      ),
    );
  else {
    if (mode === "screen") log(vocabNote);
    for (const r of results) {
      const st = statusOf(r);
      log(`${MARK[st]} ${r.path}${r.unreadable ? `: unreadable JSON (${r.unreadable})` : ""}`);
      for (const e of r.errors) log(`  ${MARK.fail} ${e}`);
    }
  }
  const order = { pass: 0, unverifiable: 1, fail: 2 };
  const worst = results.map(statusOf).reduce((w, s) => (order[s] > order[w] ? s : w), "pass");
  return EXIT[worst];
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
