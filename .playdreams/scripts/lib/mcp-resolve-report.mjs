// mcp-resolve-report — the read-only half of mcp-resolve.mjs: classify each changed or preserved
// server and render the diff + resolution summary. Pure except readShippedNames (best-effort reads).
// SECRET SAFETY: works on .mcp.json, which holds only `${VAR}` placeholders; never reads `.env`.
import nodeFs from "node:fs";
import { join } from "node:path";
import { readBridgeAdapters } from "./editor-bridge.mjs";

const servers = (cfg) => cfg?.mcpServers ?? {};

const j = (v) => JSON.stringify(v);
// Every server field EXCEPT `description` is behavioral. A `description` string is documentation:
// the update balloons it with npx/shim gotcha notes (e.g. 749→1919 chars), which looks alarming in a
// raw diff but changes NOTHING about how the server runs. Separating the two is the whole point.
const envDiff = (a, b) => {
  const A = a ?? {};
  const B = b ?? {};
  const removed = Object.keys(A).filter((k) => !(k in B));
  const added = Object.keys(B).filter((k) => !(k in A));
  const changed = Object.keys(A).filter((k) => k in B && j(A[k]) !== j(B[k]));
  return { removed: removed.sort(), added: added.sort(), changed: changed.sort() };
};

// Classify ONE changed server: which non-description fields differ (`functional`), the env delta, and
// whether the description also changed. Pure. A server whose ONLY diff is `description` → not
// functional (documentation-only). Any other differing field → functional.
export function classifyServerChange(activeServer = {}, sidecarServer = {}) {
  const keys = new Set([...Object.keys(activeServer), ...Object.keys(sidecarServer)]);
  const changedFields = [...keys].filter(
    (k) => k !== "description" && j(activeServer[k]) !== j(sidecarServer[k]),
  );
  const has = (k) => changedFields.includes(k);
  return {
    changedFields: changedFields.sort(),
    categories: {
      launch: has("command") || has("args"),
      env: has("env"),
      net: has("url") || has("headers") || has("type"),
    },
    envDelta: envDiff(activeServer.env, sidecarServer.env),
    descChanged: j(activeServer.description) !== j(sidecarServer.description),
    functional: changedFields.length > 0,
  };
}

// Split the CHANGED set into functional vs description-only, with aggregate counts for the headline.
// Pure. `descriptionsUpdated` counts EVERY changed server whose description moved (functional too).
export function classifyChanges(changed = [], active = {}, sidecar = {}) {
  const aS = servers(active);
  const sS = servers(sidecar);
  const functional = [];
  const descriptionOnly = [];
  for (const name of changed) {
    const cls = { name, ...classifyServerChange(aS[name], sS[name]) };
    (cls.functional ? functional : descriptionOnly).push(cls);
  }
  const withEnv = functional.filter((r) => r.categories.env);
  const pureTrim = (r) =>
    r.envDelta.removed.length > 0 && !r.envDelta.added.length && !r.envDelta.changed.length;
  return {
    functional,
    descriptionOnly,
    counts: {
      launch: functional.filter((r) => r.categories.launch).length,
      env: withEnv.length,
      envAllTrims: withEnv.length > 0 && withEnv.every(pureTrim),
      net: functional.filter((r) => r.categories.net).length,
      descriptionsUpdated: [...functional, ...descriptionOnly].filter((r) => r.descChanged).length,
      descriptionOnly: descriptionOnly.length,
    },
  };
}

// A preserved (active-only) server is NOT automatically a user addition. `.mcp.json` is COMPOSED per
// engine (mcp-base + engines/<engine>/mcp.json), so an active file composed for a DIFFERENT engine
// than the one config.json declares carries the other engine's servers — and they survive here
// looking exactly like a hand-added one (a Unity project keeping godot's editor bridge, and vice versa).
// Classifying against the SHIPPED fragments makes the three cases decidable instead of guessed:
// a stale wrong-engine leftover, a server the harness genuinely dropped/renamed, or a true unknown.
// Pure. No declared engine → everything is "unknown": the conservative answer, since a wrong
// "safe to remove" is the only failure mode worth avoiding here. Never guess an engine.
export function classifyPreservedServer(
  name,
  { declaredEngine = null, baseNames = [], engineFragmentNames = {} } = {},
) {
  if (!declaredEngine) return { kind: "unknown" };
  const namesOf = (e) => engineFragmentNames[e] ?? [];
  if (baseNames.includes(name) || namesOf(declaredEngine).includes(name))
    return { kind: "harness-removed" };
  const other = Object.keys(engineFragmentNames)
    .filter((e) => e !== declaredEngine)
    .sort()
    .find((e) => namesOf(e).includes(name));
  return other ? { kind: "other-engine", engine: other } : { kind: "unknown" };
}

// The fs edge for the classification above: the declared engine, the base server names, and one
// name set per SHIPPED engine fragment — enumerated from disk, so engine names are never hardcoded.
// Every read is best-effort: a missing, unreadable or malformed file contributes NO names. An
// honest PRESERVED report must never be able to break the reconcile it only annotates.
export function readShippedNames({ root, fsLike = nodeFs }) {
  const readJson = (p) => {
    try {
      return JSON.parse(fsLike.readFileSync(p, "utf8"));
    } catch {
      return null;
    }
  };
  const serverNames = (p) => Object.keys(readJson(p)?.mcpServers ?? {});
  const enginesDir = join(root, ".playdreams", "engines");
  let engines = [];
  try {
    engines = fsLike.readdirSync(enginesDir);
  } catch {
    engines = [];
  }
  const engineFragmentNames = {};
  for (const e of engines) engineFragmentNames[e] = serverNames(join(enginesDir, e, "mcp.json"));
  // An editor-bridge adapter's server belongs to its engine's composition too.
  for (const a of readBridgeAdapters(root, { fsLike }))
    engineFragmentNames[a.engine] = [...(engineFragmentNames[a.engine] ?? []), a.server];
  return {
    declaredEngine: readJson(join(root, ".playdreams", "config.json"))?.engine ?? null,
    baseNames: serverNames(join(root, ".playdreams", "mcp-base.json")),
    engineFragmentNames,
  };
}

const fmtVal = (v) => (v === undefined ? "(unset)" : typeof v === "string" ? v : j(v));
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

// The behavioral field-level diff for one functional server — command/args/url/headers/type before→
// after, and env as removed/added/changed KEYS (with placeholder values; never a secret). The giant
// description string is deliberately NOT dumped here.
function fieldDiffLines(a = {}, b = {}, cls) {
  const out = [];
  const viaShim =
    Array.isArray(b.args) && b.args.some((x) => /mcp-env-launch\.mjs$/.test(String(x)));
  for (const k of cls.changedFields) {
    if (k !== "env") {
      out.push(`${k}: ${fmtVal(a[k])}  →  ${fmtVal(b[k])}`);
      continue;
    }
    const { removed, added, changed } = cls.envDelta;
    const shimNote = viaShim ? "  (now delivered by the shim --map)" : "";
    if (removed.length)
      out.push(
        `env: removed ${removed.map((x) => `${x}=${fmtVal(a.env[x])}`).join(", ")}${shimNote}`,
      );
    if (added.length)
      out.push(`env: added ${added.map((x) => `${x}=${fmtVal(b.env[x])}`).join(", ")}`);
    if (changed.length)
      out.push(
        `env: changed ${changed.map((x) => `${x}: ${fmtVal(a.env[x])} → ${fmtVal(b.env[x])}`).join(", ")}`,
      );
  }
  return out;
}

// Render the diff + resolution summary. Pure — deterministic from its inputs, no I/O, no values.
// FUNCTIONAL changes lead (field-level); DESCRIPTION-ONLY changes collapse to one line (docs, no
// behavior change) so a description balloon can never masquerade as a config change.
export function renderResolveReport({
  diff,
  preserved,
  active = {},
  sidecar = {},
  apply = false,
  shipped = {},
}) {
  const aS = servers(active);
  const sS = servers(sidecar);
  const { functional, descriptionOnly, counts: c } = classifyChanges(diff.changed, active, sidecar);
  const lines = [
    apply
      ? "[mcp-resolve] Adopting .mcp.json.harness-new → .mcp.json (the composed sidecar is authoritative):"
      : "[mcp-resolve] DRY RUN — pending .mcp.json.harness-new sidecar (no changes written):",
    `  SUMMARY: ${plural(c.launch, "launch change")}, ${plural(c.env, c.envAllTrims ? "env-trim" : "env change")}, ${plural(c.net, "url/header/type change")}, ${plural(c.descriptionsUpdated, "description")} updated (docs only), ${diff.added.length} added, ${preserved.length} preserved.`,
  ];
  if (functional.length) {
    lines.push(`  FUNCTIONAL CHANGES (${functional.length}) — behavior differs, sidecar adopted:`);
    for (const r of functional) {
      lines.push(`    ${r.name}:`);
      for (const line of fieldDiffLines(aS[r.name], sS[r.name], r)) lines.push(`      ${line}`);
      if (r.descChanged) lines.push("      (+ description updated — docs, not shown)");
    }
  }
  if (descriptionOnly.length)
    lines.push(
      `  DESCRIPTION-ONLY (${descriptionOnly.length}): ${descriptionOnly.map((r) => r.name).join(", ")} — description text updated only, no behavior change.`,
    );
  if (diff.added.length) lines.push(`  ADDED (${diff.added.length}): ${diff.added.join(", ")}`);
  if (diff.same.length) lines.push(`  SAME (${diff.same.length}): ${diff.same.join(", ")}`);
  if (preserved.length) {
    const cls = preserved.map((name) => ({ name, ...classifyPreservedServer(name, shipped) }));
    const pick = (kind) => cls.filter((r) => r.kind === kind);
    lines.push(
      `  PRESERVED (${preserved.length}) — only in your .mcp.json, carried forward (removal stays your call):`,
    );
    for (const r of pick("other-engine"))
      lines.push(
        `    ${r.name}  (belongs to the ${r.engine} engine fragment, not the declared engine (${shipped.declaredEngine}) — almost certainly a stale wrong-engine leftover, safe to remove)`,
      );
    for (const r of pick("harness-removed"))
      lines.push(
        `    ${r.name}  (shipped by this engine's composition but absent from the update — the harness removed or renamed it, safe to delete)`,
      );
    for (const r of pick("unknown"))
      lines.push(
        `    ${r.name}  (no shipped fragment defines it — possibly user-added; if the harness intentionally removed it, delete it manually)`,
      );
  }
  lines.push(
    `  → resolved: ${Object.keys(sS).length + preserved.length} server(s) = ${Object.keys(sS).length} from the update + ${preserved.length} preserved.`,
  );
  return lines;
}
