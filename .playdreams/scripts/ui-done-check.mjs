import "./lib/script-run.mjs";
// ui-done-check — the decidable "UI done" checks on a resolved ui-spec.json (any engine), run
// beside mobile-ui-check in the mobile-ui-audit skill and at ui-concept-generation Step 7:
//
//   radius  one corner-radius scale: the styles elements use hold at most UI_DONE_LIMITS
//           .maxNonPillRadii distinct non-pill radii (fail); two radii within nearRadiusPx are a
//           warn. A pill (2r >= the element's min_size height - pillSlackPx) is a shape, not a step.
//   accent  one accent colour: the saturated hue families on interactive (Button*) fills, minus
//           the family most styled elements fill with, number at most maxAccentFamilies (fail).
//   states  every state the screen's pattern spec marks required (its states[], pd-gdk state ids)
//           lists element ids that exist in this ui-spec (fail when one is missing). No pattern
//           spec for the screen -> unverifiable, never a pass.
//
//   node .playdreams/scripts/ui-done-check.mjs <ui-spec.json>... [--patterns <dir>] [--project <dir>] [--json]
// --patterns defaults to <project>/.playdreams/var/jen/ui-patterns (the pattern spec is <screen>.json).
// exit: 0 pass · 1 fail · 2 unverifiable · 3 an input absent
import nodeFs from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { PATTERNS_DIR } from "./pattern-check.mjs";
import { EXIT, MARK } from "./verdict.mjs";

// Measured 2026-12-15 on the 7 ui-specs of a released game and the 4 emit fixtures: non-pill radii
// per screen max 4 (18,20,21,28), accent families max 1; the accent count is the same at a 20-30
// degree hue gap. Reproduce: ui-done-check.mjs <specs> --json (radius.nonPill, accent.accents).
export const UI_DONE_LIMITS = Object.freeze({
  maxNonPillRadii: 4,
  nearRadiusPx: 1,
  pillSlackPx: 2,
  accentHueGapDeg: 25,
  accentMinSat: 0.45,
  accentMinLight: 0.2,
  accentMaxLight: 0.85,
  maxAccentFamilies: 1,
});

/** Every element in the tree, depth-first. */
export function allElements(spec) {
  const out = [];
  const walk = (els) => {
    for (const el of els ?? []) {
      out.push(el);
      walk(el.children);
    }
  };
  walk(spec?.elements);
  return out;
}

/** "#rrggbb[aa]" -> { h (0-360), s (0-1), l (0-1) }, or null when not a hex colour. */
export function hexToHsl(hex) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(hex ?? ""));
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(m[1].slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s, l };
}

const radiusValues = (cr) => {
  if (typeof cr === "number") return [cr];
  if (cr && typeof cr === "object") return Object.values(cr).filter((v) => typeof v === "number");
  return [];
};

/** -> { nonPill: number[] (sorted, distinct), pill: number[], near: [a, b][] } */
export function radiusScale(spec, limits = UI_DONE_LIMITS) {
  const nonPill = new Set();
  const pill = new Set();
  for (const el of allElements(spec)) {
    const style = spec.styles?.[el.style];
    if (!style) continue;
    const h = Array.isArray(el.min_size) ? el.min_size[1] : null;
    for (const r of radiusValues(style.corner_radius)) {
      if (h && r * 2 >= h - limits.pillSlackPx) pill.add(r);
      else nonPill.add(r);
    }
  }
  const sorted = [...nonPill].sort((a, b) => a - b);
  const near = [];
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i] - sorted[i - 1] <= limits.nearRadiusPx) near.push([sorted[i - 1], sorted[i]]);
  return { nonPill: sorted, pill: [...pill].sort((a, b) => a - b), near };
}

/** Single-linkage clusters of hues in degrees (wrap-around aware). */
export function hueFamilies(hues, gap = UI_DONE_LIMITS.accentHueGapDeg) {
  const hs = [...new Set(hues.map((h) => Math.round(h)))].sort((a, b) => a - b);
  if (!hs.length) return [];
  const groups = [[hs[0]]];
  for (let i = 1; i < hs.length; i++) {
    if (hs[i] - hs[i - 1] <= gap) groups[groups.length - 1].push(hs[i]);
    else groups.push([hs[i]]);
  }
  if (groups.length > 1 && hs[0] + 360 - hs[hs.length - 1] <= gap) {
    const last = groups.pop();
    groups[0] = [...last, ...groups[0]];
  }
  return groups;
}

/** -> { families: number[][], dominant: index|null, accents: number[][] } */
export function accentFamilies(spec, limits = UI_DONE_LIMITS) {
  const fills = [];
  for (const el of allElements(spec)) {
    const c = hexToHsl(spec.styles?.[el.style]?.bg_color);
    if (!c || c.s < limits.accentMinSat) continue;
    if (c.l <= limits.accentMinLight || c.l >= limits.accentMaxLight) continue;
    fills.push({ h: c.h, button: /Button/.test(String(el.node_type ?? "")) });
  }
  const families = hueFamilies(
    fills.map((f) => f.h),
    limits.accentHueGapDeg,
  );
  const familyOf = (h) => families.findIndex((g) => g.includes(Math.round(h)));
  const counts = new Map();
  for (const f of fills) counts.set(familyOf(f.h), (counts.get(familyOf(f.h)) ?? 0) + 1);
  const dominant = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
  const onButtons = new Set(fills.filter((f) => f.button).map((f) => familyOf(f.h)));
  const accents = [...onButtons].filter((k) => k !== dominant).map((k) => families[k]);
  return { families, dominant, accents };
}

/** -> { status: pass|fail|unverifiable, missing: [{state, id}], why? } */
export function statesCoverage(spec, pattern) {
  if (!pattern)
    return { status: "unverifiable", missing: [], why: "no pattern spec for this screen" };
  const ids = new Set(allElements(spec).map((e) => e.id));
  const missing = [];
  for (const st of pattern.states ?? [])
    if (st.need === "required")
      for (const id of st.elements ?? []) if (!ids.has(id)) missing.push({ state: st.id, id });
  return { status: missing.length ? "fail" : "pass", missing };
}

/** One spec (+ its pattern spec or null) -> { status, findings[{check, level, msg}], radius, accent, states } */
export function checkUiDone(spec, { pattern = null, limits = UI_DONE_LIMITS } = {}) {
  const findings = [];
  const radius = radiusScale(spec, limits);
  if (radius.nonPill.length > limits.maxNonPillRadii)
    findings.push({
      check: "radius",
      level: "fail",
      msg: `${radius.nonPill.length} corner radii (${radius.nonPill.join(", ")}) > ${limits.maxNonPillRadii}: pick one scale`,
    });
  for (const [a, b] of radius.near)
    findings.push({
      check: "radius",
      level: "warn",
      msg: `radii ${a} and ${b} are one step apart — merge them?`,
    });
  const accent = accentFamilies(spec, limits);
  if (accent.accents.length > limits.maxAccentFamilies)
    findings.push({
      check: "accent",
      level: "fail",
      msg: `${accent.accents.length} accent hue families on buttons (${accent.accents.map((g) => g.join("/")).join(" | ")}) > ${limits.maxAccentFamilies}`,
    });
  const states = statesCoverage(spec, pattern);
  for (const m of states.missing)
    findings.push({
      check: "states",
      level: "fail",
      msg: `${m.state}: element "${m.id}" is not in this ui-spec`,
    });
  const fail = findings.some((f) => f.level === "fail");
  const status = fail ? "fail" : states.status === "unverifiable" ? "unverifiable" : "pass";
  return { status, findings, radius, accent, states };
}

export function main(argv, { log = console.log, fsLike = nodeFs } = {}) {
  const json = argv.includes("--json");
  const flag = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const valued = new Set(["--patterns", "--project"]);
  const files = argv.filter((a, i) => !a.startsWith("--") && !valued.has(argv[i - 1]));
  if (!files.length) {
    log("usage: ui-done-check.mjs <ui-spec.json>... [--patterns <dir>] [--project <dir>] [--json]");
    return EXIT.unverifiable;
  }
  const absent = files.filter((f) => !fsLike.existsSync(f));
  if (absent.length) {
    log(`${MARK.absent} ui-done: input not found: ${absent.join(", ")}`);
    return EXIT.absent;
  }
  const patternsDir = flag("patterns") ?? join(flag("project") ?? ".", PATTERNS_DIR);
  const results = files.map((p) => {
    let spec;
    try {
      spec = JSON.parse(fsLike.readFileSync(p, "utf8"));
    } catch (e) {
      return {
        path: p,
        status: "unverifiable",
        findings: [],
        why: `unreadable JSON (${e.message})`,
      };
    }
    const pp = join(patternsDir, `${spec.screen}.json`);
    let pattern = null;
    try {
      pattern = fsLike.existsSync(pp) ? JSON.parse(fsLike.readFileSync(pp, "utf8")) : null;
    } catch {
      pattern = null;
    }
    return { path: p, pattern: pattern ? pp : null, ...checkUiDone(spec, { pattern }) };
  });
  if (json) log(JSON.stringify(results, null, 2));
  else
    for (const r of results) {
      const extra =
        r.why ?? (r.states?.why ? `states unverifiable: ${r.states.why} (${patternsDir})` : "");
      log(`${MARK[r.status]} ${r.path}${extra ? `: ${extra}` : ""}`);
      for (const f of r.findings)
        log(`  ${f.level === "fail" ? MARK.fail : "[!]"} ${f.check}: ${f.msg}`);
    }
  const order = { pass: 0, unverifiable: 1, fail: 2 };
  const worst = results.reduce((w, r) => (order[r.status] > order[w] ? r.status : w), "pass");
  return EXIT[worst];
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
