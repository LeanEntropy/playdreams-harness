// Stock Art Studio tabs shipped as plugin folders (3D Character Studio): their routes, page assets
// and MCP actions, wired into the studio host and the action registry.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { mintTicket, readTicket } from "./art-gallery-stream.mjs";
import { foldEvents, readEvents, registryPaths } from "./art-registry.mjs";
import { requestTarget } from "./art-write-root.mjs";
import { characterBlenderRunner, recoverStages } from "./characters-blender.mjs";
import { oldGodotImporter } from "./characters-engine.mjs";
import { characterGameRoot, exportConfig, gameFence } from "./characters-export-roots.mjs";
import { extensionHost } from "./characters-extensions-host.mjs";
import { createStudioJobs, loadSqlite, mcpJobActor } from "./characters-jobs.mjs";
import { stampedAppend } from "./characters-lineage.mjs";
import { readCharacterSettings, writeCharacterSettings } from "./characters-settings.mjs";
import { artDirectionSwatches } from "./characters-swatches.mjs";
import { approvePagePublish, charPublishEntry } from "./playdreams-mcp/actions-char-publish.mjs";
import { PAGE_KEY_HEADER } from "./playdreams-mcp/approvals.mjs";
import { readJsonBody } from "./sprite-studio-api-http.mjs";
import { checkRequest, secretsMatch } from "./sprite-studio-auth.mjs";
import { registerAssetMap } from "./sprite-studio-shell-assets.mjs";
export const projectActions = [];
function readContext(repoRoot) {
  const { engine, exportRoots } = exportConfig(repoRoot);
  return {
    config: { engine },
    paths: {
      jobs: join(repoRoot, ".playdreams", "var", "characters"),
      projectRoot: repoRoot,
      exportRoots,
      items: join(repoRoot, "art", "items"),
      characters: join(repoRoot, "art", "characters"),
    },
    registry: { records: () => foldEvents(readEvents(repoRoot).events) },
    swatches: artDirectionSwatches(repoRoot),
    settings: readCharacterSettings(repoRoot),
    writeSettings: (patch) => writeCharacterSettings(repoRoot, patch),
    // Every publish install path must lie inside the configured game dir.
    contain: gameFence(characterGameRoot(repoRoot)),
    extensions: extensionHost(repoRoot, engine),
    oldGodotImporter: () => oldGodotImporter(repoRoot),
  };
}
export const projectRoutes = new Map();
const owners = new WeakMap();
const studioJobs = new WeakMap();
let startJobs;
// The art registry, read strictly: a torn or partly skipped events file is refused.
function strictRecords(repoRoot) {
  const { events, skipped, offset } = readEvents(repoRoot);
  const size = statSync(registryPaths(repoRoot).events, { throwIfNoEntry: false })?.size ?? 0;
  if (skipped || offset !== size) throw Error("Incomplete art registry");
  return foldEvents(events);
}
// Host-only capability. No request can enable jobs or vouch for an input: `reviewed(input)` is
// the host's trust check (characters-jobs.mjs registryReviewed: a registry record with an actor).
// Every Blender job (tint, render, split; rig also needs allowRigDrafts) uses that one check.
// `run` replaces the Blender process runner (characters-blender.mjs), for tests only.
// `jobsOn` re-reads the toggle at every admission, so switching it off refuses new jobs at once.
export async function enableCharacterJobs(
  studio,
  { blender, reviewed, actorForLink, pageActor, allowRigDrafts = false, run, jobsOn },
) {
  const { repoRoot, projectGeneration: generation } = studio;
  const on = () => (jobsOn ? jobsOn() : readCharacterSettings(repoRoot).jobs) === true;
  if (owners.has(studio) || typeof actorForLink !== "function" || typeof reviewed !== "function")
    throw Error("Invalid character job host");
  const paths = {
    ...readContext(repoRoot).paths,
    jobs: join(repoRoot, ".playdreams", "var", "characters"),
  };
  const isCurrent = (g) =>
    g === studio.projectGeneration &&
    studio.repoRoot === repoRoot &&
    studio.projectLive?.() === true;
  const localJobs = await startJobs(
    {
      paths,
      generation,
      isCurrent,
      registry: {
        records: () => strictRecords(repoRoot),
        // The plugin passes the host-resolved request actor (ctx.jobActor); NO_ACTOR without one.
        append: (event, actor) => stampedAppend(repoRoot, actor)(event),
      },
      trustedRig: (input) => on() && allowRigDrafts === true && reviewed({ ...input }) === true,
      trustedTint: (input) => on() && reviewed({ ...input }) === true,
      trustedSplit: (input) => on() && reviewed({ ...input }) === true,
    },
    blender,
    run,
  );
  const entry = { localJobs, actorForLink, pageActor, allowRigDrafts };
  owners.set(studio, entry);
  return () => {
    if (owners.get(studio) === entry) owners.delete(studio);
    return localJobs.shutdown();
  };
}
// Studio start (playdreams-mcp/studio-app.mjs): local Blender jobs run while the Settings toggle is
// on and Blender and Node 22.13+ are there. Off by default; a jobs write re-checks the toggle.
export function startProjectJobs(studio, hub) {
  const jobs = createStudioJobs({
    studio,
    hub,
    enable: enableCharacterJobs,
    readSettings: () => readCharacterSettings(studio.repoRoot),
    records: () => strictRecords(studio.repoRoot),
  });
  studioJobs.set(studio, jobs);
  jobs.sync().catch(() => {});
  return { stop: () => jobs.stop().catch(() => {}) };
}
function requestContext(studio, meta, deps) {
  const ctx = readContext(studio.repoRoot);
  const jobs = studioJobs.get(studio);
  if (jobs) {
    ctx.jobs = jobs.availability();
    ctx.writeSettings = (patch) => {
      const next = writeCharacterSettings(studio.repoRoot, patch);
      if (patch && "jobs" in patch) jobs.sync().catch(() => {});
      return next;
    };
  }
  const owner = owners.get(studio);
  if (!owner) return ctx;
  ctx.paths.jobs = join(studio.repoRoot, ".playdreams", "var", "characters");
  ctx.generation = studio.projectGeneration;
  ctx.localJobs = owner.localJobs;
  ctx.allowRigDrafts = owner.allowRigDrafts;
  // A page route is the studio UI; an MCP write is Jen's link or the hook-stamped caller.
  ctx.jobActor = (req) => (req ? owner.pageActor : mcpJobActor(owner.actorForLink, meta, deps));
  return ctx;
}
// A linked MCP call's plugin context: the live checkout of this generation, the caller's own link.
function linkedContext(deps, meta, scope, generation = deps.studio.projectGeneration) {
  return {
    ...requestContext(deps.studio, meta, deps),
    canWrite: () =>
      deps.studio.projectGeneration === generation &&
      meta?.via === "mcp" &&
      !!meta.linkId &&
      deps.studio.projectLive?.() === true &&
      (scope === "read" ? !deps.target : deps.target?.root === deps.studio.repoRoot),
  };
}
const publishing = (ctx) => ({ ...ctx, config: { ...ctx.config, enablePublish: true } });
// Stock plugin folders under .playdreams/studio-plugins/ (stock-hashes.json covers them like any
// shipped file, so there is no separate trust pin). A linked file is still refused. An install
// profile that does not ship a plugin folder (the art-only install) simply has no such tab.
const plugins = [{ path: "studio-plugins/characters" }];
for (const { path } of plugins) {
  const base = new URL(`../${path}/`, import.meta.url);
  if (!existsSync(new URL("plugin.json", base))) continue;
  function verified(file) {
    const target = fileURLToPath(new URL(file, base));
    if (relative(realpathSync.native(target), target) !== "")
      throw new Error("Linked project plugin");
    return readFileSync(target);
  }
  const manifest = JSON.parse(verified("plugin.json"));
  registerAssetMap(manifest.id, {
    files: Object.fromEntries(manifest.assets.map((name) => [name, true])),
    root: () => fileURLToPath(new URL("client/", base)),
    gate: (name) => !!verified(`client/${name}`),
  });
  const plugin = await import(new URL("plugin.mjs", base));
  const { register, actions, startLocalJobs } = plugin;
  const stage = (jobs) => join(jobs, "blender-stage");
  startJobs = async (ctx, blender, run) =>
    startLocalJobs({
      ...ctx,
      sqlite: await loadSqlite(),
      recoverWorkers: async (jobs) => recoverStages(stage(jobs)),
      blenderRun: characterBlenderRunner({
        bin: blender,
        stageRoot: stage(ctx.paths.jobs),
        ...(run ? { run } : {}),
      }),
    });
  for (const action of actions) {
    if (
      !manifest.actions.includes(action.name) ||
      (action.scope !== "read" &&
        !(
          action.scope === "write" &&
          action.target === "checkout" &&
          !action.paid &&
          !action.destructive
        )) ||
      action.button !== false
    )
      throw new Error("Unexpected project action");
    projectActions.push({
      ...action,
      handler(args, deps, meta) {
        let run;
        register({
          ...linkedContext(deps, meta, action.scope),
          mcp: {
            bind(name, fn) {
              if (name === action.name) run = fn;
            },
          },
        });
        return run(args);
      },
    });
  }
  // char_publish: destructive, so never through the loop above (actions-char-publish.mjs).
  const { planPublish, publishTint, publishAction } = plugin;
  const host = (deps, meta) => publishing(linkedContext(deps, meta, "write"));
  projectActions.push(charPublishEntry({ planPublish, publishTint, action: publishAction, host }));
  for (const route of manifest.routes) {
    if (!/^(GET|POST) [a-z-]+$/.test(route)) throw new Error("Unsupported plugin route");
    const [method, leaf] = route.split(" ");
    projectRoutes.set(`${method} plugin/${manifest.id}/${leaf}`, async (req, cfg, query) => {
      // Settings turn local Blender jobs on: owner-only, so the page key, not the shared token.
      const key = typeof cfg.pageKey === "function" ? cfg.pageKey() : cfg.pageKey;
      // An import changes the game's files, so that is only ever the user's own click too.
      if (
        (route === "POST settings" || route === "POST extension-import") &&
        !secretsMatch(req.headers?.[PAGE_KEY_HEADER], key)
      )
        return { ok: false, status: 403, code: "BAD_PAGE_KEY", error: "needs the page key" };
      if (
        (route === "POST draft" ||
          route === "POST loadouts" ||
          route === "POST face-clips" ||
          route === "POST poses" ||
          route === "POST events" ||
          route === "POST extension-values" ||
          route === "POST extension-preview" ||
          route === "POST extension-import" ||
          route === "POST rig-map" ||
          route === "POST sockets" ||
          route === "POST elements" ||
          route === "POST selections" ||
          route === "POST requests" ||
          route === "POST settings" ||
          route === "POST publish" ||
          route === "POST publish-plan" ||
          route.startsWith("POST job")) &&
        cfg.projectLive?.() === true &&
        req.headers["x-pd-generation"] === String(cfg.projectGeneration)
      )
        requestTarget(req, cfg, { required: true });
      let read;
      const bind = (verb) => (name, handler) => {
        if (verb === method && name === leaf) read = handler;
      };
      register({
        ...(route === "POST publish" || route === "POST publish-plan"
          ? {
              ...publishing(requestContext(cfg)),
              approvePublish: (r, p) => approvePagePublish(cfg, r, p),
            }
          : requestContext(cfg)),
        auth: {
          checkRequest: (request) => checkRequest(request, { port: cfg.port, token: cfg.token }),
        },
        generation: cfg.projectGeneration,
        readJson: readJsonBody,
        canWrite: (request) =>
          cfg.projectLive?.() === true &&
          request.headers["x-pd-generation"] === String(cfg.projectGeneration) &&
          requestTarget(request, cfg, { required: true })?.root === cfg.repoRoot,
        tickets: {
          mint: (path, sha, scope) => mintTicket(cfg.token, path, sha, Date.now(), scope),
          read: (ticket) => readTicket(cfg.token, ticket, Date.now()),
        },
        routes: { get: bind("GET"), post: bind("POST") },
      });
      return read(req, query);
    });
  }
}
