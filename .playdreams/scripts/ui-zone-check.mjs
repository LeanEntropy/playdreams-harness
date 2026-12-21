#!/usr/bin/env node
// ui-zone-check — a mockup checked against the runtime UI it must coexist with. Two decidable
// checks, both a mockup vs what actually ships:
//
//   zones (I331)  hero-prop bounding boxes vs the screen's RESERVED runtime-UI rects. Reserved =
//                 every placed (anchor + min_size) element of the screen's ui-spec except pure
//                 backdrops, nested offsets added to the parent's origin — the same absolute
//                 placement every emitter writes — plus any `reserved` rects the props file lists
//                 (e.g. measured from a capture). ANY overlap of positive area fails.
//   hud   (I237)  the mockup's HUD element set must EQUAL the shipped HUD node list that
//                 design-sources reports for the screen's .tscn. Leaves are compared by name
//                 (lower-case, separators stripped): an extra mockup leaf is INVENTED, a shipped
//                 leaf the mockup lacks is MISSING. Either fails.
//
// usage: node ui-zone-check.mjs zones --spec <ui-spec.json> --props <props.json> [--json]
//        node ui-zone-check.mjs hud --spec <mockup ui-spec.json> [--screen <q>] [--root <dir>] [--json]
// props.json: { viewport?: {width,height}, props: [{id, rect:{x,y,w,h}}], reserved?: [{id, rect}] }
// exit: 0 pass · 1 fail · 2 nothing to compare · 3 an input file absent
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { collectSources } from "./design-sources.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { EXIT } from "./verdict.mjs";

const BACKDROP = new Set(["TextureRect", "ColorRect", "NinePatchRect", "Control"]);
const finite = (n) => typeof n === "number" && Number.isFinite(n);
// A rect is a finite origin plus a finite, NON-NEGATIVE size. Anything else is malformed.
const isRect = (r) =>
  Boolean(r) && ["x", "y", "w", "h"].every((k) => finite(r[k])) && r.w >= 0 && r.h >= 0;

/** Reserved runtime-UI rects of a ui-spec: [{ id, rect }]. */
export function reservedFromSpec(spec) {
  const out = [];
  const walk = (els, ox, oy) => {
    for (const el of els ?? []) {
      const placed = el.anchor && Array.isArray(el.min_size);
      const x = ox + (el.anchor?.offset_x ?? 0);
      const y = oy + (el.anchor?.offset_y ?? 0);
      if (placed && !BACKDROP.has(el.node_type))
        out.push({ id: el.id, rect: { x, y, w: el.min_size[0], h: el.min_size[1] } });
      walk(el.children, placed ? x : ox, placed ? y : oy);
    }
  };
  walk(spec?.elements, 0, 0);
  return out;
}

const overlapArea = (a, b) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** { props, reserved } -> { status, overlaps[{prop, reserved, area}], why? } */
// A malformed rect — supplied, or derived from the spec — is unverifiable, never dropped: a
// dropped reserved rect is exactly the zone a prop could overlap unseen.
export function checkZones({ props, reserved }) {
  const p = props ?? [];
  const r = reserved ?? [];
  const bad = [...p, ...r].filter((x) => !isRect(x?.rect)).map((x) => x?.id ?? "(no id)");
  if (bad.length)
    return {
      status: "unverifiable",
      overlaps: [],
      why: `malformed rect(s) — need finite x/y and finite non-negative w/h: ${bad.join(", ")}`,
    };
  if (!p.length)
    return { status: "unverifiable", overlaps: [], why: "no hero-prop rects to check" };
  if (!r.length)
    return { status: "unverifiable", overlaps: [], why: "no reserved runtime-UI rects" };
  const overlaps = [];
  for (const a of p)
    for (const b of r) {
      const area = overlapArea(a.rect, b.rect);
      if (area > 0) overlaps.push({ prop: a.id, reserved: b.id, area });
    }
  return {
    status: overlaps.length ? "fail" : "pass",
    overlaps,
    props: p.length,
    reserved: r.length,
  };
}

const key = (name) =>
  String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const leaves = (paths) => paths.filter((p) => !paths.some((q) => q.startsWith(`${p}/`)));

/** Leaf ids of the mockup's HUD: the subtree under an element whose id names "hud". */
export function mockupHud(spec) {
  const find = (els) => {
    for (const el of els ?? []) {
      if (/hud/i.test(el.id ?? "")) return el.children ?? [];
      const hit = find(el.children);
      if (hit) return hit;
    }
    return null;
  };
  const hud = find(spec?.elements) ?? (spec?.screen_type === "hud" ? spec.elements : null);
  if (!hud) return null;
  const out = [];
  const walk = (els) => {
    for (const el of els) el.children?.length ? walk(el.children) : out.push(el.id);
  };
  walk(hud);
  return out.sort();
}

/** { root, spec, screen? } -> { status, invented[], missing[], scenes[], why? } */
export function checkHud({ root = ".", spec, screen }) {
  const mock = mockupHud(spec);
  const base = { invented: [], missing: [], scenes: [] };
  if (!mock)
    return {
      ...base,
      status: "unverifiable",
      why: "the mockup has no element named for the HUD and is not a hud screen",
    };
  const q = screen ?? spec?.screen;
  if (!q) return { ...base, status: "unverifiable", why: "no screen to look up (pass --screen)" };
  const scenes = collectSources(root, q).scenes.filter((s) => s.hudNodes.length);
  if (!scenes.length)
    return {
      ...base,
      status: "unverifiable",
      why: `design-sources found no shipped scene for "${q}" with a HUD node list`,
    };
  const shipped = scenes.flatMap((s) => leaves(s.hudNodes));
  const shippedKeys = new Set(shipped.map((p) => key(p.split("/").pop())));
  const mockKeys = new Set(mock.map(key));
  const invented = mock.filter((id) => !shippedKeys.has(key(id)));
  const missing = shipped.filter((p) => !mockKeys.has(key(p.split("/").pop())));
  return {
    status: invented.length || missing.length ? "fail" : "pass",
    invented,
    missing,
    scenes: scenes.map((s) => s.path),
    shipped,
    mockup: mock,
  };
}

function render(mode, r) {
  if (r.status === "unverifiable") return `[?] ${mode}: ${r.why}`;
  if (mode === "zones")
    return r.status === "pass"
      ? `[V] zones: ${r.props} hero prop(s) clear of ${r.reserved} reserved UI rect(s)`
      : r.overlaps
          .map(
            (o) =>
              `[X] zones: hero prop "${o.prop}" overlaps reserved UI "${o.reserved}" (${o.area}px²)`,
          )
          .join("\n");
  const lines = [`${r.status === "pass" ? "[V]" : "[X]"} hud vs ${r.scenes.join(", ")}`];
  if (r.invented.length) lines.push(`  invented in mockup (not shipped): ${r.invented.join(", ")}`);
  if (r.missing.length) lines.push(`  shipped but missing from mockup: ${r.missing.join(", ")}`);
  return lines.join("\n");
}

export function main(argv, log = console.log) {
  const [mode, ...rest] = argv;
  const flag = (n) => {
    const i = rest.indexOf(`--${n}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (mode !== "zones" && mode !== "hud") {
    log(
      "usage: ui-zone-check.mjs zones --spec <ui-spec> --props <props.json> | hud --spec <mockup> [--screen <q>] [--root <dir>]",
    );
    return EXIT.unverifiable;
  }
  const files = mode === "zones" ? [flag("spec"), flag("props")] : [flag("spec")];
  const absent = files.filter((f) => !f || !existsSync(f));
  if (absent.length) {
    log(`[?] ${mode}: input not found: ${absent.map((f) => f ?? "(unset)").join(", ")}`);
    return EXIT.absent;
  }
  let docs;
  try {
    docs = files.map((f) => JSON.parse(readFileSync(f, "utf8")));
  } catch (e) {
    log(`[?] ${mode}: unreadable JSON (${e.message})`);
    return EXIT.unverifiable;
  }
  let r;
  if (mode === "zones") {
    const [spec, props] = docs;
    const vp = props.viewport;
    if (
      vp &&
      spec.viewport &&
      (vp.width !== spec.viewport.width || vp.height !== spec.viewport.height)
    )
      r = {
        status: "unverifiable",
        why: `props are in ${vp.width}x${vp.height}, the spec in ${spec.viewport.width}x${spec.viewport.height} — two pixel spaces`,
      };
    else
      r = checkZones({
        props: props.props,
        reserved: [...reservedFromSpec(spec), ...(props.reserved ?? [])],
      });
  } else
    r = checkHud({ root: resolve(flag("root") ?? "."), spec: docs[0], screen: flag("screen") });
  log(rest.includes("--json") ? JSON.stringify(r, null, 2) : render(mode, r));
  return EXIT[r.status];
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
