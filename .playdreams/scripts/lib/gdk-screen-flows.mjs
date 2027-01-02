// gdk-screen-flows — the ONE harness reader of pd-gdk's screen-flow tools. Every consumer goes
// through these functions, never the raw tool text:
//
//   gdk_get_screen_flows {genre_id, flow?}     -> readScreenFlows
//   gdk_list_reference_screens {genre_id, ...} -> readReferenceScreens
//   gdk_list_ui_patterns / gdk_get_ui_pattern  -> readUiPatterns
//
// Input: what the tool returned — the parsed JSON body, its JSON text, or the raw MCP result
// ({ isError, content: [{ type: "text", text }] }) — or null when the tool was not called.
// Output: { status: "ok", ... } | { status: "absent", reason } | { status: "error", code, why }
// | { status: "unrecognized", why }. Never a throw.
//
// "absent" is the normal answer while the tools roll out: no result, a tool the server does not
// list ("Unknown tool"), and the typed codes screen_flows_not_authored / screen_flows_unavailable.
// The caller then falls back to the get_genre_details text. Typed errors branch on `code`, never on
// the error prose; a body with schema_version above SCHEMA_VERSION is refused, not guessed at.

export const SCHEMA_VERSION = 1;
export const ABSENT_CODES = Object.freeze([
  "screen_flows_not_authored",
  "screen_flows_unavailable",
]);
const UNKNOWN_TOOL_RE = /unknown tool/i;
const CANONICAL_STATES = ["loading", "empty", "error"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.length > 0;
const strOr = (v, d = null) => (typeof v === "string" ? v : d);
const strArr = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === "string") : []);

function parseText(text, isError) {
  try {
    return { body: JSON.parse(text), isError };
  } catch {
    if (UNKNOWN_TOOL_RE.test(text)) return { absent: "the server does not list this tool" };
    return { why: `not a JSON tool result${isError ? ` (error: ${text.slice(0, 120)})` : ""}` };
  }
}

/** Any accepted input -> { body } | { absent } | { error: {code, why} } | { why } */
function unwrap(source) {
  if (source === null || source === undefined) return { absent: "the tool was not called" };
  let r = typeof source === "string" ? parseText(source, false) : { body: source, isError: false };
  if (r.body && Array.isArray(r.body.content)) {
    const text = r.body.content.find((c) => c?.type === "text")?.text;
    if (typeof text !== "string") return { why: "an MCP result with no text content" };
    r = parseText(text, r.body.isError === true);
  }
  if (!r.body) return r;
  const b = r.body;
  if (!isObj(b)) return { why: "the tool result is not a JSON object" };
  if (isStr(b.code)) {
    if (ABSENT_CODES.includes(b.code)) return { absent: b.code };
    return { error: { code: b.code, why: strOr(b.error, b.code) } };
  }
  if (isStr(b.error)) {
    if (UNKNOWN_TOOL_RE.test(b.error)) return { absent: "the server does not list this tool" };
    return { error: { code: "untyped", why: b.error } };
  }
  if (r.isError) return { why: "an error result with no code or error field" };
  if (typeof b.schema_version === "number" && b.schema_version > SCHEMA_VERSION)
    return {
      why: `schema_version ${b.schema_version} is newer than this harness reads (${SCHEMA_VERSION})`,
    };
  return { body: b };
}

function settle(u, read) {
  if (u.absent) return { status: "absent", reason: u.absent };
  if (u.error) return { status: "error", ...u.error };
  if (u.why) return { status: "unrecognized", why: u.why };
  const out = read(u.body);
  return out.why ? { status: "unrecognized", why: out.why } : { status: "ok", ...out };
}

function readFlow(f) {
  if (!isObj(f) || !isStr(f.id) || !isStr(f.kind) || !Array.isArray(f.screens))
    return { why: "a flow lacks id, kind or screens" };
  for (const s of f.screens)
    if (!isObj(s) || !isStr(s.id)) return { why: `flow ${f.id}: a screen lacks id` };
  return { flow: f };
}

/** gdk_get_screen_flows -> { genreId, contentVersion, flows, notApplicable, patternsUsed, referenceScreens } */
export function readScreenFlows(source) {
  return settle(unwrap(source), (b) => {
    if (!isStr(b.genre_id) || !Array.isArray(b.flows))
      return { why: "a screen-flows answer needs genre_id and flows[]" };
    const flows = [];
    for (const f of b.flows) {
      const r = readFlow(f);
      if (r.why) return r;
      flows.push(r.flow);
    }
    return {
      genreId: b.genre_id,
      contentVersion: strOr(b.content_version),
      flows,
      notApplicable: Array.isArray(b.not_applicable) ? b.not_applicable : [],
      patternsUsed: Array.isArray(b.patterns_used)
        ? b.patterns_used.filter((p) => isStr(p?.id))
        : [],
      referenceScreens: Array.isArray(b.reference_screens)
        ? b.reference_screens.filter((s) => isStr(s?.url))
        : [],
    };
  });
}

/** gdk_list_reference_screens -> { total, contentVersion, screens: [{url, path, genre_id, ...}] } */
export function readReferenceScreens(source) {
  return settle(unwrap(source), (b) => {
    if (!Array.isArray(b.results)) return { why: "a reference-screens answer needs results[]" };
    const screens = [];
    for (const s of b.results) {
      if (!isObj(s) || !isStr(s.url) || !isStr(s.path))
        return { why: "a reference screen lacks url or path" };
      screens.push({
        url: s.url,
        path: s.path,
        genre_id: strOr(s.genre_id),
        game: strOr(s.game),
        developer: strOr(s.developer),
        kind: strOr(s.kind),
        variant: strOr(s.variant),
        screen_type: strOr(s.screen_type),
        flow: strOr(s.flow),
        elements: strArr(s.elements),
      });
    }
    return {
      total: typeof b.total === "number" ? b.total : screens.length,
      contentVersion: strOr(b.content_version),
      screens,
    };
  });
}

/** gdk_list_ui_patterns ({patterns}), gdk_get_screen_flows ({patterns_used}) or gdk_get_ui_pattern
 * (one pattern object) -> { patterns: [{id, name, category, summary, deprecated_by}], ids: live ids } */
export function readUiPatterns(source) {
  return settle(unwrap(source), (b) => {
    const list = Array.isArray(b.patterns)
      ? b.patterns
      : Array.isArray(b.patterns_used)
        ? b.patterns_used
        : isStr(b.id)
          ? [b]
          : null;
    if (!list) return { why: "no patterns, patterns_used or pattern id in the answer" };
    const patterns = list
      .filter((p) => isStr(p?.id))
      .map((p) => ({
        id: p.id,
        name: strOr(p.name),
        category: strOr(p.category),
        summary: strOr(p.summary),
        deprecated_by: strOr(p.deprecated_by),
      }));
    return { patterns, ids: patterns.filter((p) => !p.deprecated_by).map((p) => p.id) };
  });
}

/** A readScreenFlows "ok" result + a screen id -> { flow, screen } | null */
export function findFlowScreen(flows, screenId) {
  for (const flow of flows?.flows ?? [])
    for (const screen of flow.screens) if (screen.id === screenId) return { flow, screen };
  return null;
}

/**
 * Seed a per-screen pattern spec (ui-pattern-schema.json) from one flow screen. The seed carries
 * what pd-gdk decided (presentation, screen_type, states, entry/exit, patterns, monetization hook)
 * and leaves Jen's half empty — layout, hierarchy, the element ids per required state, borrowed /
 * must_differ, sources — so pattern-check fails it until she fills that in from the screens she
 * opened. -> { seed } | { why }
 */
export function seedPatternSpec(flows, screenId) {
  if (flows?.status !== "ok")
    return {
      why: `no screen flows to seed from (${flows?.reason ?? flows?.why ?? flows?.status})`,
    };
  const hit = findFlowScreen(flows, screenId);
  if (!hit) return { why: `no screen "${screenId}" in the ${flows.genreId} flows` };
  const { flow, screen } = hit;
  const states = (screen.states ?? [])
    .filter((s) => isStr(s?.id))
    .map((s) => ({ id: s.id, need: "required", shows: strOr(s.shows, ""), elements: [] }));
  for (const id of CANONICAL_STATES)
    if (!states.some((s) => s.id === id)) states.push({ id, need: "n/a", why: "" });
  const hook = isObj(screen.monetization_hook) ? screen.monetization_hook : { type: "none" };
  const typed = isStr(screen.screen_type) ? { screen_type: screen.screen_type } : {};
  return {
    seed: {
      schema_version: 1,
      screen: screen.id,
      genre: flows.genreId,
      ...typed,
      presentation: strOr(screen.presentation, "page"),
      layout: "",
      hierarchy: [],
      states,
      entry: (screen.entry ?? []).map((e) => ({
        from: strOr(e?.from, ""),
        trigger: strOr(e?.trigger, ""),
      })),
      exit: (screen.exit ?? []).map((e) => ({
        to: strOr(e?.to, ""),
        trigger: strOr(e?.trigger, ""),
      })),
      monetization_hook: isStr(hook.note)
        ? { type: strOr(hook.type, "none"), note: hook.note }
        : { type: strOr(hook.type, "none") },
      patterns: strArr(screen.patterns),
      pattern_not_pixels: { borrowed: [], must_differ: [] },
      sources: [],
      seeded_from: {
        genre_id: flows.genreId,
        content_version: flows.contentVersion ?? "",
        flow: flow.id,
        screen: screen.id,
        pattern_not_pixels: strOr(screen.pattern_not_pixels, ""),
      },
    },
  };
}
