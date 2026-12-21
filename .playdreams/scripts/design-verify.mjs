import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { DESIGN_LOG, DESIGN_VERIFY, GAME_PILLARS, resolveRead, SCOPE_STATE } from "./paths.mjs";

// Deterministic answer to "is this design deliverable structurally sound?" — the
// Civi-side analogue of verify-feature.mjs. This is LAYER 1 only: machine gates the
// authoring model cannot fudge (pillar count, feature->pillar traceability, GDD
// completeness, scope budget, design-log shape). The subjective half — the Design
// Scorecard (pillar distinctness, core-loop tightness, differentiation) — is LAYER 2,
// scored by an INDEPENDENT judge or the human, and lives outside this file.
//
// designVerdict is PURE (takes already-read artifact objects); readDesignInputs does
// the injectable I/O. Each gate is pass | fail | skip — skip = not-applicable (no
// features yet, no budget configured), and never blocks, exactly like verify-feature
// short-circuiting a docs-only turn. WHEN this runs (which lane/stage) is a gate's job,
// not this module's — same split as verify-feature.mjs vs verify-feature-gate.mjs.
//
// Shape-tolerant by design: game-pillars.json has no pinned schema in the harness, so
// normalizePillars accepts array-of-strings, array-of-objects, {pillars:[…]}, or a map.

const DOCS_GDD = "docs/GDD.md";
const DOCS_BACKLOG = "docs/backlog.md";
const DOCS_FEATURES = "docs/features";
const MIN_PILLARS = 3;
const MAX_PILLARS = 5; // GDD template: "3-5 design pillars". 3 is Civi's preference (a Layer-2 concern).

const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
const stripQuotes = (s) => s.replace(/^["']|["']$/g, "");

// ── shape-tolerant parsers (exported for tests) ──

export function normalizePillars(raw) {
  if (raw == null) return { list: [], shape: "absent" };
  if (!Array.isArray(raw) && typeof raw === "object" && Array.isArray(raw.pillars)) {
    return { ...normalizePillars(raw.pillars), shape: "wrapped" };
  }
  if (Array.isArray(raw)) {
    const list = raw
      .map((p, i) => {
        if (typeof p === "string") return { id: slug(p), name: p };
        if (p && typeof p === "object") {
          const name = p.name ?? p.title ?? p.pillar ?? p.id ?? `pillar-${i + 1}`;
          return { id: slug(p.id ?? name), name: String(name) };
        }
        return { id: `pillar-${i + 1}`, name: `pillar-${i + 1}` };
      })
      .filter((p) => p.id);
    return { list, shape: "array" };
  }
  if (typeof raw === "object") {
    return { list: Object.keys(raw).map((k) => ({ id: slug(k), name: k })), shape: "map" };
  }
  return { list: [], shape: "indeterminate" };
}

// Minimal YAML-frontmatter reader (no dependency): handles `key: value`, inline
// `key: [a, b]`, and block `key:` followed by `- item` lines. Enough for pillar links.
export function parseFrontmatter(text = "") {
  const m = /^﻿?---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(text);
  if (!m) return { data: {}, body: text };
  const data = {};
  let key = null;
  for (const line of m[1].split("\n")) {
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && key) {
      if (!Array.isArray(data[key])) data[key] = [];
      data[key].push(stripQuotes(item[1].trim()));
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1];
    const val = kv[2].trim();
    if (val === "") data[key] = [];
    else if (/^\[.*\]$/.test(val))
      data[key] = val
        .slice(1, -1)
        .split(",")
        .map((s) => stripQuotes(s.trim()))
        .filter(Boolean);
    else data[key] = stripQuotes(val);
  }
  return { data, body: text.slice(m[0].length) };
}

// Pillar tokens a feature declares: frontmatter `pillar`/`pillars`, else a body
// `Pillar(s): …` line. Returns normalized slugs (possibly empty = orphan).
export function featurePillarRefs(feature = {}) {
  const refs = new Set();
  const fm = feature.data ?? {};
  for (const k of ["pillar", "pillars", "Pillar", "Pillars"]) {
    const v = fm[k];
    if (Array.isArray(v))
      v.forEach((x) => {
        refs.add(slug(x));
      });
    else if (typeof v === "string" && v.trim())
      v.split(",").forEach((x) => {
        refs.add(slug(x));
      });
  }
  const bm = /(?:^|\n)\s*\**\s*pillars?\s*\**\s*:\s*([^\n]+)/i.exec(feature.body ?? "");
  if (bm)
    bm[1].split(",").forEach((x) => {
      const s = slug(x.replace(/\*+/g, ""));
      if (s) refs.add(s);
    });
  return [...refs].filter(Boolean);
}

const refMatchesPillar = (ref, p) =>
  !!ref &&
  (ref === p.id ||
    ref === slug(p.name) ||
    (ref.length >= 4 && (p.id.includes(ref) || ref.includes(p.id))));

// Locate a GDD section by any of `names`; report whether it exists and is non-placeholder
// (the template seeds italic `_…_` prompts, which do NOT count as filled).
export function gddSection(gddText = "", names = []) {
  const lines = gddText.split("\n");
  const want = names.map(slug);
  const i = lines.findIndex((l) => {
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    return h && want.includes(slug(h[2]));
  });
  if (i < 0) return { found: false, filled: false };
  const level = /^(#{1,6})/.exec(lines[i])[1].length;
  const body = [];
  for (let j = i + 1; j < lines.length; j++) {
    const h = /^(#{1,6})\s+/.exec(lines[j]);
    if (h && h[1].length <= level) break;
    body.push(lines[j]);
  }
  const filled = body.some((l) => {
    const t = l.trim();
    return t !== "" && !/^_.*_$/.test(t) && !/^#{1,6}\s/.test(t) && !/^[-*]\s*$/.test(t);
  });
  return { found: true, filled };
}

// Entry numbers in an append-only design log. A heading line (`## 12 — Title`,
// `### ADR-12: …`) counts its leading number; a non-heading line must carry an
// explicit marker (`12.`, `12)`, `ADR-12`) so prose numbers ("bank 10 orbs") don't.
export function designLogNumbers(text = "") {
  const nums = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      const m = /^(?:adr[- ]?|decision\s+|#)?(\d{1,4})\b/i.exec(heading[1].trim());
      if (m) nums.push(Number(m[1]));
      continue;
    }
    const m = /^(?:adr[- ]?(\d{1,4})|(\d{1,4})[.):])/i.exec(line);
    if (m) nums.push(Number(m[1] ?? m[2]));
  }
  return nums;
}

// ── the pure verdict ──

export function designVerdict(inputs = {}, opts = {}) {
  if (inputs.claimed === false) {
    return { ok: true, failed: [], gates: [], reason: "no design deliverable claimed this turn" };
  }
  const min = opts.minPillars ?? MIN_PILLARS;
  const max = opts.maxPillars ?? MAX_PILLARS;
  const { list: pillars } = normalizePillars(inputs.pillars);
  const features = Array.isArray(inputs.features) ? inputs.features : [];
  const gates = [];
  const add = (id, status, evidence) => gates.push({ id, status, evidence });

  // A. pillar-count — a claimed design must define 3-5 pillars.
  if (pillars.length === 0)
    add("pillar-count", "fail", "no pillars defined (game-pillars.json absent or empty)");
  else if (pillars.length < min || pillars.length > max)
    add("pillar-count", "fail", `${pillars.length} pillars (expected ${min}-${max})`);
  else add("pillar-count", "pass", `${pillars.length} pillars`);

  // B. feature-traceability — every feature names a known pillar (no orphans).
  if (features.length === 0) add("feature-traceability", "skip", "no docs/features/*.md yet");
  else if (pillars.length === 0)
    add("feature-traceability", "skip", "pillars unavailable for matching");
  else {
    const orphans = features
      .filter((f) => {
        const refs = featurePillarRefs(f);
        return refs.length === 0 || !refs.some((r) => pillars.some((p) => refMatchesPillar(r, p)));
      })
      .map((f) => f.name);
    if (orphans.length)
      add("feature-traceability", "fail", `orphan feature(s): ${orphans.join(", ")}`);
    else add("feature-traceability", "pass", `${features.length} feature(s) trace to a pillar`);
  }

  // C. pillar-coverage — every pillar is served by >=1 feature.
  if (features.length === 0 || pillars.length === 0)
    add("pillar-coverage", "skip", "needs both pillars and features");
  else {
    const refsByFeature = features.map(featurePillarRefs);
    const uncovered = pillars
      .filter((p) => !refsByFeature.some((refs) => refs.some((r) => refMatchesPillar(r, p))))
      .map((p) => p.name);
    if (uncovered.length)
      add("pillar-coverage", "fail", `pillar(s) with no feature: ${uncovered.join(", ")}`);
    else add("pillar-coverage", "pass", "every pillar is served by a feature");
  }

  // D. gdd-complete — required sections present and non-placeholder.
  if (!inputs.gddText) add("gdd-complete", "fail", "docs/GDD.md missing");
  else {
    const required = [
      ["Game Pillars"],
      ["Core Gameplay Loop", "Core Loop"],
      ["Win/Loss Conditions", "Win/Loss"],
    ];
    const gaps = required
      .filter((names) => {
        const s = gddSection(inputs.gddText, names);
        return !s.found || !s.filled;
      })
      .map((n) => n[0]);
    if (gaps.length) add("gdd-complete", "fail", `missing/placeholder: ${gaps.join(", ")}`);
    else add("gdd-complete", "pass", "pillars + core loop + win/loss are filled");
  }

  // E. scope-budget — feature count within a configured ceiling (skip if none set).
  const budget =
    inputs.scopeState?.scope?.featureBudget ??
    inputs.scopeState?.featureBudget ??
    opts.featureBudget;
  if (budget == null) add("scope-budget", "skip", "no feature budget configured");
  else if (features.length > budget)
    add("scope-budget", "fail", `${features.length} features > budget ${budget} (scope creep)`);
  else add("scope-budget", "pass", `${features.length}/${budget} features`);

  // F. backlog-present — advisory: full reconciliation is a Layer-2/judge concern.
  if (inputs.backlogText && inputs.backlogText.trim())
    add("backlog-present", "pass", "docs/backlog.md exists");
  else add("backlog-present", "skip", "no docs/backlog.md (reconciliation is judged in Layer 2)");

  // G. design-log-wellformed — append-only entries are uniquely & monotonically numbered.
  const nums = designLogNumbers(inputs.designLogText ?? "");
  if (!inputs.designLogText || nums.length === 0)
    add("design-log-wellformed", "skip", "no numbered design-log entries");
  else {
    const dupes = nums.filter((n, i) => nums.indexOf(n) !== i);
    const monotonic = nums.every((n, i) => i === 0 || n > nums[i - 1]);
    if (dupes.length)
      add(
        "design-log-wellformed",
        "fail",
        `duplicate entry number(s): ${[...new Set(dupes)].join(", ")}`,
      );
    else if (!monotonic)
      add(
        "design-log-wellformed",
        "fail",
        "entry numbers are not strictly increasing (was an entry edited in place?)",
      );
    else add("design-log-wellformed", "pass", `${nums.length} well-formed entries`);
  }

  const failed = gates.filter((g) => g.status === "fail").map((g) => g.id);
  return {
    ok: failed.length === 0,
    failed,
    gates,
    reason: failed.length
      ? `design gates failed: ${failed.join(", ")}`
      : "all applicable design gates pass",
  };
}

// ── injectable I/O ──

export function readDesignInputs({
  root = ".",
  existsFn = nodeFs.existsSync,
  readFileFn = (p) => nodeFs.readFileSync(p, "utf8"),
  readDirFn = (p) => nodeFs.readdirSync(p),
} = {}) {
  const readJson = (rel) => {
    const p = resolveRead(nodePath.join(root, rel));
    try {
      return existsFn(p) ? JSON.parse(readFileFn(p)) : null;
    } catch {
      return null;
    }
  };
  const readText = (rel) => {
    const p = resolveRead(nodePath.join(root, rel));
    try {
      return existsFn(p) ? readFileFn(p) : null;
    } catch {
      return null;
    }
  };
  const featuresDir = nodePath.join(root, DOCS_FEATURES);
  let features = [];
  try {
    if (existsFn(featuresDir)) {
      features = readDirFn(featuresDir)
        .filter((f) => f.endsWith(".md"))
        .map((f) => ({ name: f, ...parseFrontmatter(readFileFn(nodePath.join(featuresDir, f))) }));
    }
  } catch {
    features = [];
  }
  return {
    claimed: true,
    pillars: readJson(GAME_PILLARS),
    features,
    gddText: readText(DOCS_GDD),
    backlogText: readText(DOCS_BACKLOG),
    scopeState: readJson(SCOPE_STATE),
    designLogText: readText(DESIGN_LOG),
  };
}

// CLI: node design-verify.mjs [--root <dir>] [--write] [--no-design]
// Prints the verdict JSON; exits 0 (ok) / 1 (a gate failed). --write records the
// artifact to <root>/.playdreams/var/state/design-verify.json for a Stop-hook gate.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? (argv[i + 1] ?? true) : undefined;
  };
  const root = typeof flag("root") === "string" ? flag("root") : ".";
  const verdict = argv.includes("--no-design")
    ? designVerdict({ claimed: false })
    : designVerdict(readDesignInputs({ root }));
  if (argv.includes("--write")) {
    try {
      const out = nodePath.join(root, DESIGN_VERIFY);
      nodeFs.mkdirSync(nodePath.dirname(out), { recursive: true });
      nodeFs.writeFileSync(out, JSON.stringify(verdict, null, 2));
    } catch (err) {
      process.stderr.write(`[design-verify] write failed: ${err.message}\n`);
    }
  }
  console.log(JSON.stringify(verdict));
  process.exit(verdict.ok ? 0 : 1);
}
