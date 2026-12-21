// Pure spec + checklist logic for the app-store deploy layer. No I/O side effects beyond loadSpec
// (a thin JSON read). Everything else is a pure function so store-deploy.mjs can gather on disk and
// hand the collected shape here for a deterministic, unit-testable checklist verdict.
//
// Spec files: .playdreams/store-specs/{play,apple}.json — machine-readable extraction of the research
// report (fields + char limits, assets + pixel specs, console-only surfaces, per-flow requirements).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appleListingItems } from "./store-spec-apple.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SPEC_DIR = join(HERE, "..", "store-specs");

export const STORES = ["play", "apple"];
export const FLOWS = ["new", "update"];

export function loadSpec(store, dir = DEFAULT_SPEC_DIR) {
  if (!STORES.includes(store))
    throw new Error(`unknown store: ${store} (expected ${STORES.join("|")})`);
  return JSON.parse(readFileSync(join(dir, `${store}.json`), "utf8"));
}

// Pure: read a PNG's width/height/alpha from its IHDR header. Returns null for non-PNG / short input.
// colorType 4 (gray+alpha) and 6 (RGBA) carry an alpha channel; any other type carries transparency
// when a tRNS chunk precedes the image data — Apple rejects that screenshot just the same.
export function pngInfo(buf) {
  if (!buf || buf.length < 33) return null;
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  return { width, height, colorType, alpha: colorType === 4 || colorType === 6 || hasTrns(buf) };
}

function hasTrns(buf) {
  for (let at = 8; at + 8 <= buf.length; at += 12 + buf.readUInt32BE(at)) {
    const type = buf.toString("latin1", at + 4, at + 8);
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") return false;
  }
  return false;
}

// Pure: character count of a metadata text field (code points, trailing whitespace trimmed) + limit verdict.
export function checkTextField(text, maxChars) {
  const t = (text ?? "").replace(/\s+$/, "");
  const chars = [...t].length;
  return {
    chars,
    empty: chars === 0,
    over: maxChars ? chars > maxChars : false,
    maxChars: maxChars ?? null,
  };
}

// Pure: validate a collected asset set against its spec. files = [{ name, width, height, alpha, ext }].
// Dimension checks apply only when the file's size is known (PNGs); jpg/absent-dims skip size checks.
export function checkAsset(assetSpec, files = []) {
  const n = files.length;
  const [min, max] = assetSpec.count ?? [assetSpec.required ? 1 : 0, Infinity];
  const problems = [];
  if (n < min) problems.push(`count ${n} < required min ${min}`);
  if (max != null && n > max) problems.push(`count ${n} > max ${max}`);
  const sizes = assetSpec.sizes ?? (assetSpec.width ? [[assetSpec.width, assetSpec.height]] : null);
  for (const f of files) {
    const tag = f.name ?? "asset";
    if (sizes && f.width) {
      const ok = sizes.some(
        ([w, h]) => (f.width === w && f.height === h) || (f.width === h && f.height === w),
      );
      if (!ok)
        problems.push(
          `${tag} ${f.width}x${f.height} != required ${sizes.map((s) => s.join("x")).join(" | ")}`,
        );
    }
    if (assetSpec.minDim && f.width && Math.min(f.width, f.height) < assetSpec.minDim)
      problems.push(`${tag} min side < ${assetSpec.minDim}px`);
    if (assetSpec.maxDim && f.width && Math.max(f.width, f.height) > assetSpec.maxDim)
      problems.push(`${tag} max side > ${assetSpec.maxDim}px`);
    if (assetSpec.maxAspect && f.width) {
      const ar = Math.max(f.width, f.height) / Math.min(f.width, f.height);
      if (ar > assetSpec.maxAspect + 1e-9)
        problems.push(`${tag} aspect ${ar.toFixed(2)} > ${assetSpec.maxAspect}`);
    }
    if (assetSpec.alpha === false && f.alpha === true)
      problems.push(`${tag} has an alpha channel (not allowed)`);
  }
  return { count: n, ok: problems.length === 0, problems };
}

// Pure, ADVISORY: does a screenshot set meet the slot's `recommendation` block (featuring/recommendation
// eligibility — richer than the hard listing minimum)? A file qualifies when it has the required
// orientation, the exact aspect (±1%) and at least minWidth×minHeight. No block → trivially eligible.
export function checkRecommendation(assetSpec, files = []) {
  const rec = assetSpec?.recommendation;
  if (!rec)
    return { eligible: true, qualifying: files.length, needed: 0, rejected: [], problems: [] };
  const [aw, ah] = rec.aspect ?? [];
  const rejected = [];
  for (const f of files) {
    const why = [];
    if (!f.width || !f.height) why.push("unknown size");
    else {
      if (rec.orientation === "portrait" && f.width >= f.height) why.push("not portrait");
      if (rec.orientation === "landscape" && f.width <= f.height) why.push("not landscape");
      if (aw && ah && Math.abs(f.width / f.height - aw / ah) > (aw / ah) * 0.01)
        why.push(`aspect ${f.width}x${f.height} is not ${aw}:${ah}`);
      if (f.width < (rec.minWidth ?? 0) || f.height < (rec.minHeight ?? 0))
        why.push(`below ${rec.minWidth}x${rec.minHeight}`);
    }
    if (why.length) rejected.push({ name: f.name ?? "asset", why });
  }
  const qualifying = files.length - rejected.length;
  const needed = rec.minCount ?? 0;
  const problems =
    qualifying < needed
      ? [
          `${qualifying} qualifying ${rec.orientation ?? ""} shot(s), need ${needed} for recommendation eligibility`,
        ]
      : [];
  return { eligible: qualifying >= needed, qualifying, needed, rejected, problems };
}

export function flowFields(spec, flow) {
  return spec.fields.filter((f) => !f.flows || f.flows.includes(flow));
}
export function flowAssets(spec, flow) {
  return spec.assets.filter((a) => !a.flows || a.flows.includes(flow));
}
export function flowConsole(spec, flow) {
  return (spec.consoleOnly ?? []).filter((c) => !c.flows || c.flows.includes(flow));
}

function assetSpecLabel(a) {
  if (a.inBinary) return a.format;
  if (a.sizes)
    return `${a.sizes.map((s) => s.join("x")).join(" | ")}, ${a.count?.join("-") ?? "?"} shots`;
  if (a.width) return `${a.width}x${a.height} ${a.format ?? ""}`.trim();
  return a.format ?? "";
}

// Pure: the full checklist verdict for one store x flow, from an already-gathered `present` shape:
//   present.fields[key] = { locales: { "<locale>": {chars} } }
//   present.assets[key] = [ {name,width,height,alpha,ext}, ... ]
// `runtimeLaunch` (optional) carries the store-boundary release-verify verdict as
//   { status: "ok" | "missing" | "fail" | "override", detail } — Play Android only.
// Returns { store, flow, items[], summary } where each item has a status:
//   ok | missing | fail | override | absent-optional | manual (console/in-binary) .
// `extraItems`: caller-computed checklist items (store-claims' storeClaims) summarized with the rest.
export function evaluateChecklist({
  spec,
  flow,
  present = {},
  runtimeLaunch = null,
  extraItems = [],
}) {
  const items = [];
  for (const f of flowFields(spec, flow)) {
    const locs = present.fields?.[f.key]?.locales ?? {};
    const names = Object.keys(locs);
    let status, detail;
    if (names.length === 0) {
      status = f.required ? "missing" : "absent-optional";
      detail = f.required ? "no localized text found" : "optional, not provided";
    } else {
      const over = names.filter((l) => f.maxChars && locs[l].chars > f.maxChars);
      const empty = names.filter((l) => locs[l].chars === 0);
      if (over.length) {
        status = "fail";
        detail = `over ${f.maxChars} chars in: ${over.join(", ")}`;
      } else if (empty.length && f.required) {
        status = "fail";
        detail = `empty in: ${empty.join(", ")}`;
      } else {
        status = "ok";
        detail = `${names.length} locale(s)` + (f.maxChars ? ` (<=${f.maxChars})` : "");
      }
    }
    items.push({
      key: f.key,
      kind: "field",
      required: !!f.required,
      verify: !!f.verify,
      status,
      detail,
    });
  }
  for (const a of flowAssets(spec, flow)) {
    if (a.inBinary) {
      items.push({
        key: a.key,
        kind: "asset",
        required: !!a.required,
        verify: !!a.verify,
        status: "manual",
        detail: `in-binary — ${a.note ?? assetSpecLabel(a)}`,
        spec: assetSpecLabel(a),
      });
      continue;
    }
    const files = present.assets?.[a.key] ?? [];
    const res = checkAsset(a, files);
    let status = res.ok ? "ok" : "fail";
    if (files.length === 0) status = a.required ? "missing" : "absent-optional";
    items.push({
      key: a.key,
      kind: "asset",
      required: !!a.required,
      verify: !!a.verify,
      status,
      detail: res.problems.join("; ") || `${res.count} file(s)`,
      spec: assetSpecLabel(a),
    });
  }
  for (const c of flowConsole(spec, flow)) {
    items.push({
      key: c.key,
      kind: "console",
      required: false,
      automatable: false,
      verify: !!c.verify,
      status: "manual",
      detail: c.note ?? "",
      label: c.label,
    });
  }
  // Runtime-launch gate (WS-D/D3): the store-boundary release-verify verdict, as a blocking checklist
  // item — REQUIRED for Play Android only, and only when a BINARY is in scope (an upload/promotion, or a
  // bundle/validate given an artifact — the caller supplies `runtimeLaunch`). A listing-only check (no
  // binary) carries no launch gate, so `runtimeLaunch` is absent and no item is added. When present, the
  // caller has already applied the fail-closed posture (an absent/failing record arrives as
  // `missing`/`fail`). `ok`/`override` pass; `missing`/`fail` block (see summarize()). iOS is deferred.
  if (spec.store === "play" && runtimeLaunch) {
    items.push({
      key: "runtimeLaunch",
      kind: "runtime",
      required: true,
      verify: false,
      status: runtimeLaunch.status ?? "missing",
      detail: runtimeLaunch.detail ?? "",
    });
  }
  if (spec.store === "apple") items.push(...appleListingItems({ present }));
  items.push(...extraItems);
  return { store: spec.store, flow, items, summary: summarize(items) };
}

// Pure: roll items into counts + a ready/blocked verdict. Only required field/asset/runtime items that
// are missing or failing block; console/in-binary "manual" items are reminders, never blockers. A
// runtime-launch item that is `ok` or `override` passes (an approved, scoped override is a legitimate
// substitute for the local launch smoke — see release-verify-record.overrideValid); only `missing`/`fail`
// block.
export function summarize(items) {
  const by = { ok: 0, missing: 0, fail: 0, override: 0, "absent-optional": 0, manual: 0 };
  const blocked = [];
  for (const it of items) {
    by[it.status] = (by[it.status] ?? 0) + 1;
    if (it.required && (it.status === "missing" || it.status === "fail")) blocked.push(it.key);
  }
  const manualReminders = items.filter((it) => it.status === "manual").map((it) => it.key);
  return { counts: by, blocked, ready: blocked.length === 0, manualReminders };
}
