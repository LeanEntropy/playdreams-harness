import { inspectExport } from "../inspect.mjs";
import { godot4 } from "./godot4.mjs";
import { unity } from "./unity.mjs";
import { webThree } from "./web-three.mjs";
import { isAbsolute, relative, sep } from "node:path";
import { DEFAULT_PARTS_PALETTE, elements } from "../segment.mjs";

/**
 * @typedef {{manifest:object, character:string, glbs:Map<string,Buffer>}} Snapshot
 * Immutable neutral manifest and digest-indexed GLBs. No renderer objects.
 * @typedef {{preview:(s:Snapshot)=>Promise<Array<{severity:string,message:string}>>,
 * build:(s:Snapshot)=>Promise<Map<string,Buffer>>}} Exporter
 * Build returns relative file names and bytes. Only the host publisher may
 * validate destinations, check approval and atomically install the result.
 */
const defaults = new Map([["web","web-three"],["godot","godot4"],["unity","unity"]]);

const labels = new Map([["web","Web"],["godot","Godot 4"],["unity","Unity"]]);

// Only the selected destination is visible to the authenticated browser. Swatches come from the
// host's art direction only; the auto-parts palette is the project's setting or the seg-1 default.
// Local jobs report the host's availability ({enabled,reason,blender}) only when the host sends it.
export function settings(ctx) {
  const engine = labels.get(ctx.config?.engine);
  const palette = ctx.settings?.autoPartsPalette;
  const result = {ok:true,engine:engine ?? null,exportPath:null,
    swatches:Array.isArray(ctx.swatches) ? ctx.swatches.map(({name,hex})=>({name,hex})) : [],
    autoPartsPalette:validPalette(palette) ? palette : DEFAULT_PARTS_PALETTE.map(row=>({...row})),
    ...(ctx.jobs && typeof ctx.jobs==="object" ? {jobs:{enabled:ctx.jobs.enabled===true,
      reason:typeof ctx.jobs.reason==="string" ? ctx.jobs.reason : null,blender:ctx.jobs.blender===true}} : {}),
    ...(ctx.generation ? {generation:ctx.generation} : {})};
  const base = ctx.paths.projectRoot;
  if (!engine || typeof base !== "string" || !isAbsolute(base)) return result;
  let target;
  try { target = exportTarget(ctx); } catch { return result; }
  const path = relative(base,target.root);
  if (path && !isAbsolute(path) && path.split(sep)[0] !== "..")
    result.exportPath = path.split(sep).join("/");
  return result;
}

const parts = new Set(elements.map(e=>e.id));
export function validPalette(rows) {
  return Array.isArray(rows) && rows.length>0 && rows.length<=64 && rows.every(row=>
    row && typeof row==="object" && Object.keys(row).length===2 && parts.has(row.part) &&
    typeof row.hex==="string" && /^#[0-9a-f]{6}$/.test(row.hex));
}

// One editable setting per request: the palette, or the local jobs toggle. Returns the host patch, or null.
export function settingsPatch(body) {
  if (!body || typeof body!=="object" || Object.keys(body).length!==1) return null;
  if (typeof body.jobs==="boolean") return {jobs:body.jobs};
  if (!validPalette(body.autoPartsPalette)) return null;
  return {autoPartsPalette:body.autoPartsPalette.map(({part,hex})=>({part,hex}))};
}

/** The engine an export profile writes for: it decides whose extension values go along. */
export const profileEngine = profile => [...defaults].find(([,name])=>name===profile)?.[0] ?? null;

export function exportTarget(ctx, override) {
  const engine = ctx.config?.engine;
  const profile = override === undefined ? defaults.get(engine) : override;
  if (![...defaults.values()].includes(profile)) throw new Error("Unknown export profile");
  const root = ctx.paths.exportRoots?.[profile];
  if (typeof root !== "string" || !isAbsolute(root)) throw new Error("Missing export root");
  return {engine,profile,root};
}

const builtins=new Map([["web-three",webThree],["godot4",godot4],["unity",unity]]);

/** @param {Map<string,Exporter>} adapters */
export function selectExporter(ctx, adapters=builtins, override) {
  const target = exportTarget(ctx,override);
  const adapter = adapters.get(target.profile);
  if (typeof adapter?.preview !== "function" || typeof adapter?.build !== "function")
    throw new Error("Exporter unavailable");
  return {target,adapter};
}

// Compare the GLB alone, even when no destination or approval exists.
export function exportPreview(ctx,bytes) {
  const engine=labels.get(ctx.config?.engine) ?? null;
  let facts;
  try { facts=inspectExport(bytes); }
  catch { return {engine,blocked:"This GLB fails export checks. Check the skin hierarchy and use embedded PNG or JPEG textures."}; }
  return {engine,profiles:Array.from(defaults,([key,profile])=>({
    name:labels.get(key),messages:builtins.get(profile).checklist(facts)
  }))};
}
