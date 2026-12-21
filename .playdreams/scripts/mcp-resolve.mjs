import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  dropExplicitRemovals,
  droppedLine,
  explicitRemovals,
} from "./lib/mcp-explicit-removals.mjs";
import { fragmentVerdict } from "./lib/mcp-fragment-check.mjs";
import { gateRenamed } from "./lib/mcp-renamed.mjs";
import { readShippedNames, renderResolveReport } from "./lib/mcp-resolve-report.mjs";

// Adopt an update's recomposed .mcp.json sidecar into the active .mcp.json.
//
// WHY: /update-playdreams-harness NEVER overwrites the active .mcp.json (it may hold hand-authored
// customizations). Instead it recomposes the config from the just-updated sources and, if it
// differs, writes a SIDECAR `.mcp.json.harness-new` — then reports it and stops. Nothing adopted the
// sidecar, so an updated project kept running its STALE .mcp.json: old `npx` launches, old
// `env:{FIGMA_API_KEY:${FIGMA_PAT}}` blocks — while the correct config sat unused beside it.
//
// This tool closes that gap. The sidecar is AUTHORITATIVE (it is composed from the updated
// mcp-base + engine fragment — CLAUDE.md: ".mcp.json is composed, never hand-edit"), so it wins for
// every server it produces. A server present ONLY in the active file is carried forward and FLAGGED
// — classified against the shipped fragments as a wrong-engine leftover, a server the harness
// dropped, or a genuine user addition (the one thing the composition can't reproduce).
//
// SECRET SAFETY: .mcp.json holds only `${VAR}` placeholders; this tool never reads `.env` or prints a value.

const servers = (cfg) => cfg?.mcpServers ?? {};

// Per-server diff over the `mcpServers` keys. ADDED = in sidecar, not active; REMOVED = in active,
// not sidecar; CHANGED = in both but different JSON; SAME = in both, identical. Pure.
export function diffServers(active = {}, sidecar = {}) {
  const a = servers(active);
  const s = servers(sidecar);
  const added = [];
  const changed = [];
  const same = [];
  const removed = [];
  for (const name of Object.keys(s)) {
    if (!(name in a)) added.push(name);
    else if (JSON.stringify(a[name]) !== JSON.stringify(s[name])) changed.push(name);
    else same.push(name);
  }
  for (const name of Object.keys(a)) if (!(name in s)) removed.push(name);
  const sort = (xs) => xs.sort();
  return { added: sort(added), removed: sort(removed), changed: sort(changed), same: sort(same) };
}

// Resolve active ↔ sidecar into the config to write. Base = the sidecar (authoritative); the
// sidecar version wins for every server in both. Any server present ONLY in the active file is
// carried forward (preserved) — a genuinely user-added server the composition doesn't produce.
// Top-level non-`mcpServers` keys come from the sidecar. Pure. Returns { resolved, preserved }.
export function resolve(active = {}, sidecar = {}) {
  const a = servers(active);
  const s = servers(sidecar);
  const preserved = Object.keys(a)
    .filter((name) => !(name in s))
    .sort();
  const mcpServers = { ...s };
  for (const name of preserved) mcpServers[name] = a[name];
  return { resolved: { ...sidecar, mcpServers }, preserved };
}

// The classification + report half lives in lib/mcp-resolve-report.mjs; re-exported for importers.
export {
  classifyChanges,
  classifyPreservedServer,
  classifyServerChange,
  readShippedNames,
  renderResolveReport,
} from "./lib/mcp-resolve-report.mjs";

// The only impure edge: read active + sidecar, render, and on --apply write the resolved config and
// delete the sidecar. fsLike is injectable so tests stay hermetic.
export function runResolve({ root, argv = [], out = process.stdout, fsLike = nodeFs } = {}) {
  const w = (s) => out.write(`${s}\n`);
  // --auto (the post-update step): adopt only when nothing of the user's would be preserved.
  if (argv.includes("--auto")) return runAuto({ root, w, fsLike });
  const apply = argv.includes("--apply");
  const activePath = join(root, ".mcp.json");
  const sidecarPath = join(root, ".mcp.json.harness-new");

  const sidecar = fsLike.existsSync(sidecarPath)
    ? JSON.parse(fsLike.readFileSync(sidecarPath, "utf8"))
    : null;
  // A pending fragment, a stale-mix sidecar or a fragment-only change outranks the sidecar diff.
  const fv = fragmentVerdict({ root, fsLike, sidecar });
  if (fv) {
    for (const line of fv.lines) w(line);
    return { ok: fv.ok, noop: false, [fv.kind]: true, applied: false };
  }
  if (!sidecar) {
    w("[mcp-resolve] nothing to resolve — .mcp.json has no pending .harness-new sidecar");
    return { ok: true, noop: true };
  }
  const active = fsLike.existsSync(activePath)
    ? JSON.parse(fsLike.readFileSync(activePath, "utf8"))
    : { mcpServers: {} };

  const diff = diffServers(active, sidecar);
  const { resolved, preserved, notes, dropped } = dropExplicitRemovals(
    gateRenamed(root, resolve(active, sidecar), fsLike),
    explicitRemovals(root, { fsLike }),
  );
  if (dropped.length) w(droppedLine(dropped));
  // Reporting only: the shipped names sharpen what PRESERVED means, never what --apply writes.
  const shipped = readShippedNames({ root, fsLike });
  for (const line of renderResolveReport({ diff, preserved, active, sidecar, apply, shipped }))
    w(line);
  for (const n of notes) w(`  ${n}`);

  if (!apply) {
    w("[mcp-resolve] run again with --apply to adopt the sidecar into .mcp.json.");
    return { ok: true, applied: false, diff, preserved };
  }
  fsLike.writeFileSync(activePath, JSON.stringify(resolved, null, 2) + "\n");
  fsLike.rmSync(sidecarPath, { force: true });
  w("[mcp-resolve] Restart Claude Code to load the new MCP config.");
  return { ok: true, applied: true, diff, preserved };
}

// The resolve is the sidecar wherever both have a server, so with 0 preserved it is purely the
// update: adopting it loses nothing a review would keep. Anything preserved → the manual path.
function runAuto({ root, w, fsLike }) {
  const activePath = join(root, ".mcp.json");
  const sidecarPath = join(root, ".mcp.json.harness-new");
  if (!fsLike.existsSync(sidecarPath)) return { ok: true, noop: true };
  const sidecar = JSON.parse(fsLike.readFileSync(sidecarPath, "utf8"));
  if (fragmentVerdict({ root, fsLike, sidecar })) return { ok: true, applied: false };
  const active = fsLike.existsSync(activePath)
    ? JSON.parse(fsLike.readFileSync(activePath, "utf8"))
    : { mcpServers: {} };
  // A server the user removed on purpose is their intent, not something to hold the update for.
  const { resolved, preserved, dropped } = dropExplicitRemovals(
    gateRenamed(root, resolve(active, sidecar), fsLike),
    explicitRemovals(root, { fsLike }),
  );
  if (dropped.length) w(droppedLine(dropped));
  if (preserved.length) {
    w(
      `[mcp-resolve] .mcp.json.harness-new kept for review — your .mcp.json has ${preserved.join(", ")}, which the update does not; run node .playdreams/scripts/mcp-resolve.mjs (dry-run), then --apply`,
    );
    return { ok: true, applied: false, preserved };
  }
  fsLike.writeFileSync(activePath, JSON.stringify(resolved, null, 2) + "\n");
  fsLike.rmSync(sidecarPath, { force: true });
  const n = Object.keys(servers(resolved)).length;
  w(
    `[mcp-resolve] adopted .mcp.json.harness-new automatically: ${n} from the update + 0 preserved. Restart Claude Code to load it.`,
  );
  return { ok: true, applied: true, preserved };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const root = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
  try {
    if (!runResolve({ root, argv: process.argv.slice(2) }).ok) process.exit(1);
  } catch (e) {
    process.stderr.write(`[mcp-resolve] ${e.message}\n`);
    process.exit(1);
  }
}
