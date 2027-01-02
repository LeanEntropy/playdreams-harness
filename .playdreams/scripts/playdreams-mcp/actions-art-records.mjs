// The art group's registry and export entries (Task 2.4): art_list / art_show / art_lineage read
// the art registry the gallery reads (loadIndex + queryGallery); art_register records one project
// file through recordArt; art_export runs the studio's own engine adapters (runExport). Everything
// a record holds (paths, prompts, labels) is untrusted text and travels inside { untrusted }.
// art_export is destructive (it overwrites engine files in the game dir) and its `dest` is refused
// before any confirm when it leaves the game dir (Phaser: the repo, whose prototype it names).
// The three reads run the shared budgeted refresh first (art-registry-refresh.mjs) and carry its
// state as `scan: { complete, remaining? }`: incomplete means call again for a fresher view.
import { isAbsolute, relative, resolve } from "node:path";
import { resolveSafe } from "../art-gallery-api.mjs";
import { modelShowBlock } from "../art-gallery-model-media.mjs";
import { agentOutputOf, locationOf, queryGallery } from "../art-gallery-query.mjs";
import { listVersions, versionsView } from "../art-gallery-versions.mjs";
import { refreshIndex } from "../art-index-refresh.mjs";
import { parentNode } from "../art-provenance-adopt.mjs";
import { loadIndex } from "../art-registry.mjs";
import { locationContext } from "../art-registry-media.mjs";
import { recordArt } from "../art-registry-record.mjs";
import { refreshArt, scanState } from "../art-registry-refresh.mjs";
import { sourceContext, sourceOf } from "../art-source.mjs";
import { starContext } from "../art-stars.mjs";
import { inspectAsset, lineageSource } from "../art-version-inspect.mjs";
import { selectorProblem } from "../art-version-source.mjs";
import { assertOwned } from "../art-write-root.mjs";
import { resolveGameRoot } from "../game-dir.mjs";
import { projectIdentity } from "../lib/art-project.mjs";
import { escapesDir } from "../lib/win-cmd.mjs";
import { runExport } from "../sprite-studio-api-export.mjs";
import { actorFor, actorLabel } from "./art-actor.mjs";
import { untrusted } from "./untrusted.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const repoOf = (deps) => {
  const r = deps?.studio?.repoRoot;
  if (typeof r !== "string" || !r) throw fail(503, "NO_STUDIO", "the studio store is not mounted");
  return r;
};
const ART_ID = { type: "string", pattern: "^[A-Za-z0-9-]{1,100}$" };
const ID = { type: "string", pattern: "^[a-z][a-z0-9-]{0,62}$" };
const text = (maxLength, description) => ({ type: "string", maxLength, description });
const closed = (properties, required = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
const READ = { scope: "read", annotations: { readOnlyHint: true }, button: false };
// art_show / art_lineage: one of artId, pathId or path, plus an optional version (plan §9.4).
const SELECTOR = {
  artId: ART_ID,
  pathId: { type: "string", pattern: "^p-[0-9a-f]{24}$" },
  path: text(400, "project-relative path of the asset"),
  sha256: { type: "string", pattern: "^[0-9a-f]{64}$", description: "one version" },
};
const selectorCheck = (a) => {
  const problem = selectorProblem(a);
  if (problem) throw fail(400, "BAD_ARGS", problem);
};
const refreshed = (repoRoot, deps) => {
  // Inside a Studio host the background scan owns scanning (art-scan-host.mjs): read its state.
  const host = deps?.studio?.artScan;
  const scan = host ? host.state() : scanState(refreshArt(repoRoot));
  refreshIndex(repoRoot); // the project index beside it (git questions: this process's queue, if any)
  return scan;
};
// A write's checkout (invoke resolved it: MCP workdir / the tab's edit target); never a fallback.
const targetOf = (meta) => {
  if (!meta?.target?.root) throw fail(400, "WORKDIR_REQUIRED", "pass workdir: your checkout");
  return meta.target;
};

function recordOf(repoRoot, artId) {
  const rec = loadIndex(repoRoot).records.get(artId);
  if (!rec) throw fail(404, "NOT_FOUND", "no such art");
  return rec;
}

/** The base `dest` is relative to: the game root, or (Phaser) the repo whose prototype it names. */
export function exportDestProblem(repoRoot, engine, dest) {
  if (dest === undefined) return null;
  if (typeof dest !== "string" || !dest || isAbsolute(dest) || /^[A-Za-z]:|^[\\/]/.test(dest))
    return "dest must be a relative folder inside the game dir";
  const base = resolve(engine === "phaser" ? repoRoot : resolveGameRoot(repoRoot));
  return escapesDir(relative(base, resolve(base, dest))) ? "dest leaves the game dir" : null;
}

function lineage(index, artId, depth) {
  const kids = new Map();
  for (const r of index.records.values())
    for (const p of Array.isArray(r.parents) ? r.parents : [])
      kids.set(p, [...(kids.get(p) ?? []), r.artId]);
  const node = (id) => parentNode(index.records, id); // a worktree-only id: "not in the project"
  const walk = (id, next, d, seen) =>
    d <= 0
      ? []
      : (next(id) ?? [])
          .filter((x) => !seen.has(x) && seen.add(x))
          .map((x) => ({ ...node(x), of: walk(x, next, d - 1, seen) }));
  const rec = index.records.get(artId);
  return {
    parents: walk(artId, (id) => index.records.get(id)?.parents, depth, new Set([artId])),
    children: walk(artId, (id) => kids.get(id), depth, new Set([artId])),
    supersedes: rec?.supersedes ?? null,
    supersededBy: rec?.supersededBy ?? null,
  };
}

export const ART_RECORD_ACTIONS = [
  {
    name: "art_list",
    kind: "domain",
    paid: false,
    destructive: false,
    description:
      "List art records as the gallery shows them, newest first; filters: location, kind, origin, actor, model, text, starred, nosource, agent, screenshots.",
    schema: closed({
      location: text(32, "e.g. build, excluded"),
      kind: text(64, "e.g. sprite"),
      origin: text(32, "generated | derived | imported | hand-authored | rendered"),
      actor: text(64, "e.g. agent:jen"),
      model: text(64, "generator model"),
      text: text(200, "search text"),
      starred: { type: "boolean" },
      nosource: { type: "boolean" },
      agent: { type: "boolean" },
      screenshots: { type: "boolean" },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    }),
    ...READ,
    handler: (q, deps) => {
      const repoRoot = repoOf(deps);
      const scan = refreshed(repoRoot, deps);
      const missing = (rel) => resolveSafe(repoRoot, rel).err !== undefined;
      const ctx = { ...locationContext(repoRoot), missing };
      // Items carry pathId, sha256, rev, versionCount and pending; worktree-only assets are items.
      const registry = loadIndex(repoRoot);
      const home = projectIdentity(repoRoot).home;
      ctx.versions = listVersions(versionsView(home), registry);
      ctx.stars = starContext(home, registry.records);
      ctx.sources = sourceContext(registry.records);
      ctx.agentOutput = agentOutputOf(ctx.git, ctx.sources, ctx.stars);
      const { starred, nosource, agent, screenshots, ...rest } = q;
      const flags = { starred, nosource, agent, screenshots };
      const category = Object.keys(flags).find((k) => flags[k]);
      const query = { ...rest, versions: "1", ...(category ? { category } : {}) };
      const { total, items } = queryGallery(registry.records, ctx, query);
      return { total, scan, ...untrusted({ items }) };
    },
  },
  {
    name: "art_show",
    kind: "domain",
    paid: false,
    destructive: false,
    description:
      "One art record in full (artId): file, origin, actor, generator, prompt, refs, cost, lineage ids. Or one asset by pathId / path (any working copy, as art_list lists it): every version with its copies and rev; add sha256 for that version's dependencies and provenance. A 3D model (.glb) adds its facts (triangles, materials, animations) and whether the 3D viewer is downloaded.",
    schema: closed({ ...SELECTOR }),
    ...READ,
    validate: selectorCheck,
    handler: ({ artId, ...sel }, deps) => {
      const repoRoot = repoOf(deps);
      const scan = refreshed(repoRoot, deps);
      if (!artId || sel.sha256) {
        const by = artId ? { path: recordOf(repoRoot, artId).file?.path, ...sel } : sel;
        const shown = inspectAsset(repoRoot, by);
        const model = modelShowBlock(projectIdentity(repoRoot).home, shown);
        return { scan, ...untrusted(model ? { ...shown, model } : shown) };
      }
      const index = loadIndex(repoRoot);
      const rec = index.records.get(artId);
      if (!rec) throw fail(404, "NOT_FOUND", "no such art");
      return {
        artId,
        scan,
        location: locationOf(rec, locationContext(repoRoot)),
        starred: starContext(projectIdentity(repoRoot).home, index.records).has(rec),
        ...untrusted({ record: rec, source: sourceOf(rec, index.records) }),
      };
    },
  },
  {
    name: "art_lineage",
    kind: "domain",
    paid: false,
    destructive: false,
    description:
      "An art record's parents and children (up to depth levels) and its supersedes / supersededBy links. Select by artId, or by pathId / path (any working copy) with an optional sha256 for one version.",
    schema: closed({
      ...SELECTOR,
      depth: { type: "integer", minimum: 1, maximum: 6, default: 3 },
    }),
    ...READ,
    validate: selectorCheck,
    handler: ({ artId, depth, ...sel }, deps) => {
      const repoRoot = repoOf(deps);
      const scan = refreshed(repoRoot, deps);
      if (!artId || sel.sha256) {
        // A version's record may live only in a linked checkout's registry: walk both.
        const by = artId ? { path: recordOf(repoRoot, artId).file?.path, ...sel } : sel;
        const { records, ...src } = lineageSource(repoRoot, by);
        return { ...src, scan, ...untrusted(lineage({ records }, src.artId, depth)) };
      }
      recordOf(repoRoot, artId);
      return { artId, scan, ...untrusted(lineage(loadIndex(repoRoot), artId, depth)) };
    },
  },
  {
    name: "art_register",
    kind: "domain",
    scope: "write",
    target: "checkout",
    paid: false,
    destructive: false,
    button: false,
    description:
      "Register one media file already in the project (a repo-relative path) as art, under the calling agent as its actor.",
    schema: closed(
      {
        path: text(400, "repo-relative path of the file"),
        origin: {
          type: "string",
          enum: ["hand-authored", "imported", "rendered", "derived"],
          default: "hand-authored",
        },
        label: text(120, "a short name"),
        character: ID,
      },
      ["path"],
    ),
    handler: ({ path, origin, label, character }, deps, meta) => {
      // The file and its record live in the call's checkout: `path` is relative to it.
      const target = targetOf(meta);
      const at = resolveSafe(target.root, path);
      if (at.err === "MISSING") throw fail(404, "NOT_FOUND", "no such file");
      if (at.err) throw fail(400, "BAD_PATH", "path must name a media file inside the project");
      assertOwned(target, path);
      const actor = actorFor(meta, { chat: deps.chat, login: deps.login });
      const r = recordArt(target.root, { files: [at.abs], origin, label, character, actor });
      if (!r.artId) throw fail(500, r.error ?? "RECORD_FAILED", "the art record was not written");
      return { artId: r.artId, actor: actorLabel(actor) };
    },
  },
  {
    name: "art_export",
    kind: "domain",
    scope: "write",
    target: "checkout",
    paid: false,
    destructive: true,
    description:
      "Export an action's sprite sheet to an engine (godot | unity | phaser) under dest, a folder inside the game dir (Phaser: the prototype path). Destructive: it overwrites engine files, so the artist confirms in the studio; retry with approval_request.",
    schema: closed(
      {
        characterId: ID,
        actionId: ID,
        engine: { type: "string", enum: ["godot", "unity", "phaser"] },
        dest: text(400, "a folder relative to the game dir"),
        rev: { type: "integer", minimum: 0, description: "the character's revision (If-Match)" },
      },
      ["characterId", "actionId", "engine", "rev"],
    ),
    validate: ({ engine, dest }, deps) => {
      const problem = exportDestProblem(deps?.target?.root ?? repoOf(deps), engine, dest);
      if (problem) throw fail(400, "DEST_OUTSIDE_GAME_DIR", problem);
    },
    handler: ({ characterId, actionId, engine, dest, rev }, deps, meta) => {
      const ids = { characterId, actionId };
      const actor = actorFor(meta, { chat: deps.chat, login: deps.login });
      const out = runExport(deps.studio, engine, ids, dest, rev, actor, targetOf(meta));
      return { ...untrusted(out), actor: actorLabel(actor) };
    },
  },
  {
    name: "art_scan_stop",
    kind: "domain",
    paid: false,
    destructive: false,
    description:
      "Stop the Art Studio's background art scan, as the Gallery's Stop scanning button does. The partial scan is kept; it resumes on Rescan (or the next Studio start). Only inside a running Studio host.",
    schema: closed({}),
    scope: "read",
    handler: (_args, deps) => {
      const host = deps?.studio?.artScan;
      if (!host) throw fail(409, "NO_SCAN", "no background scan runs here (open the studio first)");
      host.stopScan();
      return { stopped: true, scan: host.state() };
    },
  },
];
