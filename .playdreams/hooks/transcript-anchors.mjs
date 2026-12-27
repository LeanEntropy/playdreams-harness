// THE ANCHOR INDEX. A mechanical, LLM-free identifier index over the region a compaction is
// about to summarise away. A narrative summary is exactly the thing that loses needle facts —
// the path, the scene, the failing test, the error code — so alongside the prose we append a
// frequency-ranked list of the identifiers OUR work is addressed by, extracted with regexes.
//
// It scans the TYPED events, not just the rendered prose: our identifiers live in tool
// arguments (`Edit(file_path: …)`, `Bash(command: node .playdreams/scripts/x.mjs …)`), and the
// rendered form truncates those at MAX_TOOL_ARG_CHARS. transcript-extract now carries the
// untruncated `tools` on every message; this file reads them.
//
// THE FAILURE MODE, NAMED: a path convention changes, every regex silently matches nothing, and
// the index still LOOKS fine because it is merely short. The mitigation is structural, in
// precompact-baseline.test.mjs: the fixture plants one identifier per category and FAILS when any
// category yields zero.
//
// Switch: PLAYDREAMS_ANCHORS=0 turns the section off (that is also the OFF arm of the ablation).
import { markdownUnits } from "../scripts/memory-write.mjs";

export const ANCHOR_MARK = "<!-- precompact:anchors — mechanical identifier index -->";
export const ANCHOR_CHAR_CAP = 1200;
export const PER_CATEGORY_CAP = 8;
export const MAX_ANCHOR_ID_CHARS = 80;
// Dropped LAST by the write budget (markdownUnits' prose bullets are priority 1, the empty-section
// placeholders 0). Justification: prose bullets are re-derivable and stay recoverable in the
// overflow file; an exact identifier is neither, and the anchors carry the most facts per char in
// the file. The block still lives INSIDE the auto region, so it can never displace the pinned
// manual region — pinned units are never candidates for dropping at all.
export const ANCHOR_PRIORITY = 2;

const PATH = "[A-Za-z0-9_\\-.]+(?:/[A-Za-z0-9_\\-.]+)*";

// Scratch work under a `wip/` directory is never indexed: memory files get committed, and a project
// whose layout check forbids tracked files naming wip/ paths could not commit them otherwise.
export const WIP_PATH = /(?:^|[/\\]|:\/\/)wip[/\\]/i;
const WIP_IN_TEXT = /(?:[^\s"'`()<>,;=:]|:(?=[/\\]))*(?<![A-Za-z0-9_.-])wip[/\\][^\s"'`()<>,;]*/gi;
/** The same for a text that goes into such a note: a path under wip/ becomes "(scratch file)". */
export const withoutWipPaths = (text) => String(text).replace(WIP_IN_TEXT, "(scratch file)");

// Ordered: the first category to claim an id keeps it, so a harness script is not also listed as
// a bare file path. Each entry is one or more global regexes; `group` picks a capture, `map`
// normalises the captured text.
export const ANCHOR_CATEGORIES = [
  {
    key: "errors",
    res: [
      /SCRIPT ERROR:[^\n]{0,100}/g,
      /\b[A-Za-z]*Error: [^\n]{0,100}/g,
      /\bERR_[A-Z0-9_]{2,}\b/g,
    ],
  },
  { key: "resources", res: [/res:\/\/[A-Za-z0-9_\-./]+/g] },
  {
    key: "scripts",
    res: [new RegExp(`\\.playdreams/(?:scripts|hooks)/${PATH}\\.mjs`, "g")],
    map: (s) => s.split("/").pop(),
  },
  { key: "files", res: [new RegExp(`${PATH}\\.(?:gd|tscn|cs|ts|mjs)\\b`, "g")] },
  { key: "scenes", res: [/\b([A-Za-z][A-Za-z0-9_]*)\.tscn\b/g], group: 1 },
  {
    key: "autoloads",
    res: [/\b(?:autoload|singleton)\b[^\n]{0,24}?\b([A-Z][A-Za-z0-9_]{2,})\b/gi],
    group: 1,
  },
  { key: "tests", res: [/\btest_[a-z0-9_]{2,}\b/g] },
  {
    key: "gates",
    res: [
      /\b(?:A_artDirection|B_gdd|C_readiness|engineGate|templateScan)\b/g,
      /\bengine gate\b/gi,
      /\btemplate scan\b/gi,
    ],
    map: (s) => {
      if (/^engine gate$/i.test(s)) return "engineGate";
      if (/^template scan$/i.test(s)) return "templateScan";
      return s;
    },
  },
  {
    key: "scopeKeys",
    res: [
      /\b(schemaVersion|engineVersion|fixBudget|fixAttempts|uiTemplates|vfxPlan|economyModel|growthModel|referenceIntake|baseDevice|templateId|approvedAt|decidedAt|lastVerdict)\b/g,
      /\bscope-state\.([A-Za-z][A-Za-z0-9_.]*)/g,
    ],
    group: 1,
  },
  {
    key: "features",
    res: [
      /docs\/features\/([a-z0-9][a-z0-9._-]*)\.md/g,
      /\b(?:--id|feature[- ]id)[=: ]+"?([a-z0-9][a-z0-9._-]{2,})/gi,
    ],
    group: 1,
  },
];

/** Every string an anchor may be found in for one message: its prose plus its tool arguments. */
export function anchorSources(message) {
  const out = [String(message?.text ?? "")];
  for (const t of message?.tools ?? []) {
    for (const v of Object.values(t?.args ?? {})) out.push(String(v));
  }
  return out;
}

/**
 * Frequency-ranked anchors per category: `Map<key, [{ id, n }]>`, capped at PER_CATEGORY_CAP.
 * Ties break on first appearance, so the same transcript always yields the same index.
 */
export function collectAnchors(messages, { perCategory = PER_CATEGORY_CAP } = {}) {
  const counts = new Map(ANCHOR_CATEGORIES.map((c) => [c.key, new Map()]));
  const claimed = new Set();
  let ordinal = 0;
  for (const message of messages ?? []) {
    for (const text of anchorSources(message)) {
      for (const cat of ANCHOR_CATEGORIES) {
        const bucket = counts.get(cat.key);
        for (const re of cat.res) {
          re.lastIndex = 0;
          for (let m = re.exec(text); m; m = re.exec(text)) {
            const raw = cat.group != null ? m[cat.group] : m[0];
            if (!raw || WIP_PATH.test(raw)) continue;
            const id = (cat.map ? cat.map(raw) : raw)
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, MAX_ANCHOR_ID_CHARS);
            // One id belongs to exactly one category: the first that claimed it.
            if (!id || (claimed.has(id) && !bucket.has(id))) continue;
            claimed.add(id);
            const cur = bucket.get(id);
            if (cur) cur.n += 1;
            else bucket.set(id, { id, n: 1, first: ordinal++ });
          }
        }
      }
    }
  }
  const out = new Map();
  for (const cat of ANCHOR_CATEGORIES) {
    const ranked = [...counts.get(cat.key).values()]
      .sort((a, b) => b.n - a.n || a.first - b.first)
      .slice(0, perCategory)
      .map(({ id, n }) => ({ id, n }));
    if (ranked.length) out.set(cat.key, ranked);
  }
  return out;
}

/** `## Anchors` markdown, or "" when nothing matched. Bounded by `charCap`, entries trimmed last. */
export function formatAnchors(index, { charCap = ANCHOR_CHAR_CAP } = {}) {
  if (!index?.size) return "";
  const head = `## Anchors\n\n${ANCHOR_MARK}\n\n`;
  // The heading counts against the cap: `charCap` bounds the whole BLOCK, not just its bullets.
  let used = head.length;
  const lines = [];
  for (const [key, entries] of index) {
    let kept = entries;
    let line = "";
    while (kept.length) {
      line = `- ${key}: ${kept.map((e) => `${e.id} (${e.n})`).join(", ")}\n`;
      if (used + line.length <= charCap) break;
      kept = kept.slice(0, -1);
      line = "";
    }
    if (!line) continue;
    used += line.length;
    lines.push(line);
  }
  return lines.length ? head + lines.join("") : "";
}

/** True unless PLAYDREAMS_ANCHORS is explicitly "0" — the ablation's OFF arm. */
export function anchorsEnabled(env = process.env) {
  return String(env?.PLAYDREAMS_ANCHORS ?? "") !== "0";
}

/** The anchor block for a set of extracted messages, honouring the switch. */
export function anchorSection(messages, { env = process.env, ...opts } = {}) {
  if (!anchorsEnabled(env)) return "";
  return formatAnchors(collectAnchors(messages, opts), opts);
}

/**
 * markdownUnits, plus: every droppable bullet at or after the anchor marker is re-ranked to
 * ANCHOR_PRIORITY. The splitter precompact-save hands to boundedWrite.
 */
export function anchorUnits(content, opts = {}) {
  const units = markdownUnits(content, opts);
  const start = String(content).indexOf(ANCHOR_MARK);
  if (start < 0) return units;
  return units.map((u) => (u.pinned || u.offset < start ? u : { ...u, priority: ANCHOR_PRIORITY }));
}
