#!/usr/bin/env node
// mobile-ui-check — the decidable half of mobile game UI, measured on the artifacts that exist:
//
//   spec     a resolved ui-spec.json (any engine — Godot, Unity, web all emit from it). Each
//            design unit is converted to points on the WORST-CASE phone (mobile-ui-metrics
//            WORST_PHONES), then:
//              touch    interactive elements' min_size >= 44 pt (fail) / 48 pt (warn)
//              spacing  interactive targets overlap (fail) or sit < 8 pt apart (warn)
//              text     text size >= 11 pt (fail) / 14 pt (warn)
//              contrast text colour vs its solid background >= 4.5:1 (3:1 at >= 24 pt)
//              safe     interactive/text elements outside the unsafe edge bands, unless the
//                       screen sits under runtime safe-area code — DETECTED per engine from the
//                       project files (mobile-ui-context safeAreaRoot); --safe-area-root overrides
//   aspects  capture PNGs cover the required aspect classes (default 9:21, 9:19.5, 9:16, 2:3, 3:4)
//
// Every mode first asks the project (mobile-ui-context mobileContext, --project <dir>, default .):
// no android/ios target -> "not applicable", exit 0, nothing measured; an absent or unreadable
// ledger, or targets never set -> unverifiable. Never assumed mobile, never assumed not.
// Fail closed: nothing measurable is `unverifiable`, never a pass. Warnings never fail.
// usage: node mobile-ui-check.mjs spec <ui-spec.json>... [--safe-area-root] [--json]
//        node mobile-ui-check.mjs aspects <capture.png>... [--require 9x16,3x4] [--json]
//        node mobile-ui-check.mjs capture <capture.png>... [--json]  (text-over-image contrast,
//          measured on the PNG via its <name>.rects.json sidecar — mobile-ui-contrast.mjs)
//        every mode: [--project <dir>]
// exit: 0 pass or not applicable · 1 fail · 2 unverifiable · 3 an input file absent
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { isEntrypoint } from "./entrypoint.mjs";
import { mobileContext, safeAreaRoot } from "./mobile-ui-context.mjs";
import { checkCapture, renderCapture } from "./mobile-ui-contrast.mjs";
import {
  ASPECTS,
  classifyAspect,
  contrastRatio,
  DEFAULT_REQUIRED_ASPECTS,
  isInteractive,
  isText,
  LIMITS,
  pngSize,
  unsafeRects,
  worstScale,
} from "./mobile-ui-metrics.mjs";
import { EXIT, MARK } from "./verdict.mjs";

// Anchor point of a named preset as a fraction of the parent. Wide/full presets have no point.
const POINT = {
  top_left: [0, 0],
  top_right: [1, 0],
  bottom_left: [0, 1],
  bottom_right: [1, 1],
  center: [0.5, 0.5],
  center_top: [0.5, 0],
  center_bottom: [0.5, 1],
  center_left: [0, 0.5],
  center_right: [1, 0.5],
};

/** Flatten a spec: [{el, rect|null, bg|null}] with absolute design-unit rects where decidable. */
export function flatten(spec) {
  const out = [];
  const styleBg = (el) => spec.styles?.[el.style]?.bg_color ?? null;
  const walk = (els, parent, inheritedBg) => {
    for (const el of els ?? []) {
      let rect = null;
      const size = Array.isArray(el.min_size) ? el.min_size : null;
      const pt = POINT[el.anchor?.preset ?? (el.anchor ? "top_left" : "")];
      if (el.anchor && size && pt && parent) {
        const x = parent.x + pt[0] * parent.w + (el.anchor.offset_x ?? 0);
        const y = parent.y + pt[1] * parent.h + (el.anchor.offset_y ?? 0);
        rect = { x, y, w: size[0], h: size[1] };
      }
      const bg = styleBg(el) ?? inheritedBg;
      out.push({ el, rect, size, bg });
      walk(el.children, rect, bg);
    }
  };
  const vp = spec.viewport;
  walk(spec.elements, vp ? { x: 0, y: 0, w: vp.width, h: vp.height } : null, null);
  return out;
}

const fontPx = (spec, el) => el.font_size ?? spec.typography?.[el.font_key]?.size ?? null;
const fgHex = (spec, el) =>
  spec.styles?.[el.style]?.font_color ?? (el.color_key ? spec.palette?.[el.color_key] : null);
const gap = (a, b) => {
  const dx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), 0);
  const dy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h), 0);
  return Math.max(dx, dy);
};
const overlaps = (a, b) =>
  Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) &&
  Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);
const r1 = (n) => Math.round(n * 10) / 10;

/** One spec -> { status, scale, device, findings[{check, level, id, msg}], measured, why? } */
export function checkSpec(spec, { safeAreaRoot = false } = {}) {
  const vp = spec?.viewport;
  if (!(vp?.width > 0 && vp?.height > 0))
    return { status: "unverifiable", findings: [], measured: 0, why: "spec has no viewport" };
  const { scale, device } = worstScale(vp);
  const pt = (u) => u * scale;
  const items = flatten(spec);
  const findings = [];
  const add = (check, level, id, msg) => findings.push({ check, level, id, msg });
  let measured = 0;

  const targets = items.filter((i) => isInteractive(i.el));
  for (const t of targets) {
    if (!t.size) continue;
    measured++;
    const w = pt(t.size[0]);
    const h = pt(t.size[1]);
    const small = Math.min(w, h);
    if (small < LIMITS.touchFailPt)
      add("touch", "fail", t.el.id, `${r1(w)}x${r1(h)} pt < ${LIMITS.touchFailPt} pt`);
    else if (small < LIMITS.touchWarnPt)
      add("touch", "warn", t.el.id, `${r1(w)}x${r1(h)} pt < ${LIMITS.touchWarnPt} dp (Android)`);
  }
  const placed = targets.filter((t) => t.rect);
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++) {
      const [a, b] = [placed[i], placed[j]];
      const ids = `${a.el.id}+${b.el.id}`;
      if (overlaps(a.rect, b.rect)) add("spacing", "fail", ids, "touch targets overlap");
      else if (pt(gap(a.rect, b.rect)) < LIMITS.spacingWarnPt)
        add("spacing", "warn", ids, `${r1(pt(gap(a.rect, b.rect)))} pt apart`);
    }

  for (const t of items.filter((i) => isText(i.el))) {
    const px = fontPx(spec, t.el);
    if (px) {
      measured++;
      const size = pt(px);
      if (size < LIMITS.textFailPt)
        add("text", "fail", t.el.id, `${r1(size)} pt < ${LIMITS.textFailPt} pt`);
      else if (size < LIMITS.textWarnPt)
        add("text", "warn", t.el.id, `${r1(size)} pt < ${LIMITS.textWarnPt} pt`);
      const fg = fgHex(spec, t.el);
      const ratio = fg && t.bg ? contrastRatio(fg, t.bg) : null;
      if (ratio !== null) {
        measured++;
        const need = size >= LIMITS.largeTextPt ? LIMITS.contrastLarge : LIMITS.contrastText;
        if (ratio < need)
          add("contrast", "fail", t.el.id, `${fg} on ${t.bg} = ${r1(ratio)}:1 < ${need}:1`);
      }
    }
  }

  if (!safeAreaRoot) {
    const bands = unsafeRects(vp, scale);
    for (const t of items.filter((i) => i.rect && (isInteractive(i.el) || isText(i.el)))) {
      measured++;
      for (const b of bands)
        if (overlaps(t.rect, b.rect))
          add("safe", "fail", t.el.id, `inside the ${b.edge} unsafe band (${r1(b.rect.h)}u)`);
    }
  }

  const fail = findings.some((f) => f.level === "fail");
  if (!fail && measured === 0)
    return {
      status: "unverifiable",
      scale,
      device,
      findings,
      measured,
      why: "no element had a measurable size, font size or colour pair",
    };
  return { status: fail ? "fail" : "pass", scale, device, findings, measured };
}

/** Capture sizes -> { status, covered{}, missing[], unclassified[] } */
export function checkAspects(captures, required = DEFAULT_REQUIRED_ASPECTS) {
  const unknown = required.filter((r) => !(r in ASPECTS));
  if (unknown.length)
    return { status: "unverifiable", why: `unknown aspect class(es): ${unknown.join(", ")}` };
  if (!captures.length) return { status: "unverifiable", why: "no captures given" };
  const covered = {};
  const unclassified = [];
  for (const c of captures) {
    const cls = classifyAspect(c);
    if (!cls) unclassified.push(`${c.path} (${c.width}x${c.height})`);
    else if (covered[cls]) covered[cls].push(c.path);
    else covered[cls] = [c.path];
  }
  const missing = required.filter((r) => !covered[r]);
  return { status: missing.length ? "fail" : "pass", covered, missing, unclassified };
}

function renderSpec(path, r) {
  if (r.status === "unverifiable") return `${MARK.unverifiable} ${path}: ${r.why}`;
  const head = `${MARK[r.status]} ${path}: ${r.measured} measurement(s) at ${r1(r.scale * 100) / 100} pt/unit (${r.device})`;
  const sa = r.safeArea;
  const safe = sa
    ? [`  safe area: ${sa.rooted ? `rooted — ${sa.source}` : `band check applied — ${sa.why}`}`]
    : [];
  const lines = r.findings.map(
    (f) => `  ${f.level === "fail" ? MARK.fail : "[!]"} ${f.check} ${f.id}: ${f.msg}`,
  );
  return [head, ...safe, ...lines].join("\n");
}

function renderAspects(r) {
  if (r.status === "unverifiable") return `${MARK.unverifiable} aspects: ${r.why}`;
  const lines = [
    `${MARK[r.status]} aspects covered: ${Object.keys(r.covered).join(", ") || "none"}`,
  ];
  if (r.missing.length) lines.push(`  missing: ${r.missing.join(", ")}`);
  if (r.unclassified.length) lines.push(`  unclassified: ${r.unclassified.join(", ")}`);
  return lines.join("\n");
}

const SEVERITY = { pass: 0, unverifiable: 1, absent: 2, fail: 3 };

export function main(argv, log = console.log) {
  const [mode, ...rest] = argv;
  const json = rest.includes("--json");
  const flag = (n) => {
    const i = rest.indexOf(`--${n}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const valued = new Set(["--require", "--project"]);
  const files = rest.filter((a, i) => !a.startsWith("--") && !valued.has(rest[i - 1]));
  if (!["spec", "aspects", "capture"].includes(mode) || !files.length) {
    log(
      "usage: mobile-ui-check.mjs spec <ui-spec.json>... [--safe-area-root] | aspects <capture.png>... [--require 9x16,3x4] | capture <capture.png>...  [--project <dir>]",
    );
    return EXIT.unverifiable;
  }
  const project = flag("project") ?? ".";
  const ctx = mobileContext(project);
  if (ctx.status !== "mobile") {
    const na = ctx.status === "not-applicable";
    log(
      json
        ? JSON.stringify({ status: ctx.status, why: ctx.why, targets: ctx.targets }, null, 2)
        : `${na ? "[-] not applicable" : `${MARK.unverifiable} project context unverifiable`}: ${ctx.why} — nothing measured`,
    );
    return na ? EXIT.pass : EXIT.unverifiable;
  }
  const absent = files.filter((f) => !existsSync(f));
  if (absent.length) {
    log(`${MARK.absent} ${mode}: input not found: ${absent.join(", ")}`);
    return EXIT.absent;
  }
  if (mode === "capture") {
    const rs = files.map((p) => ({ path: p, ...checkCapture(p) }));
    log(json ? JSON.stringify(rs, null, 2) : rs.map((r) => renderCapture(r.path, r)).join("\n"));
    return EXIT[rs.reduce((w, r) => (SEVERITY[r.status] > SEVERITY[w] ? r.status : w), "pass")];
  }
  if (mode === "aspects") {
    let caps;
    try {
      caps = files.map((p) => ({ path: p, ...pngSize(p) }));
    } catch (e) {
      log(`${MARK.unverifiable} aspects: ${e.message}`);
      return EXIT.unverifiable;
    }
    const req = flag("require")?.split(",").filter(Boolean);
    const r = checkAspects(caps, req?.length ? req : undefined);
    log(json ? JSON.stringify(r, null, 2) : renderAspects(r));
    return EXIT[r.status];
  }
  const results = files.map((p) => {
    try {
      const spec = JSON.parse(readFileSync(p, "utf8"));
      const override = rest.includes("--safe-area-root");
      const safeArea = safeAreaRoot(spec, { root: project, engine: ctx.engine, override });
      return { path: p, ...checkSpec(spec, { safeAreaRoot: safeArea.rooted }), safeArea };
    } catch (e) {
      return {
        path: p,
        status: "unverifiable",
        findings: [],
        why: `unreadable JSON (${e.message})`,
      };
    }
  });
  log(
    json ? JSON.stringify(results, null, 2) : results.map((r) => renderSpec(r.path, r)).join("\n"),
  );
  const worst = results.reduce((w, r) => (SEVERITY[r.status] > SEVERITY[w] ? r.status : w), "pass");
  return EXIT[worst];
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
