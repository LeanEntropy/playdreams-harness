// Character Studio local jobs: the Node floor. node:sqlite (the job store's owner lock) only loads
// on Node 22.13+, so it is imported dynamically here and handed to the plugin as ctx.sqlite; a
// static import would keep the whole MCP server and studio from starting on an older Node.
import { actorFor, STUDIO_UI_ACTOR } from "./playdreams-mcp/art-actor.mjs";
export const JOBS_MIN_NODE = "22.13.0";

/** @returns {Promise<{ DatabaseSync: Function } | null>} */
export async function loadSqlite() {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    return typeof DatabaseSync === "function" ? { DatabaseSync } : null;
  } catch {
    return null;
  }
}

/**
 * Whether local character jobs can run, and why not.
 * @returns {{ enabled: boolean, reason: null | "off" | "no-blender" | "needs-node-22.13" }}
 */
export function jobsAvailability({ settings, blenderBin, sqlite } = {}) {
  if (settings?.jobs !== true) return { enabled: false, reason: "off" };
  if (typeof sqlite?.DatabaseSync !== "function")
    return { enabled: false, reason: "needs-node-22.13" };
  if (!blenderBin) return { enabled: false, reason: "no-blender" };
  return { enabled: true, reason: null };
}

// Trust for a job's input is the art registry, never the request: the input model's digest must be
// the file sha256 of a live registry record that names who made it (an actor other than the scan's
// "unknown"). `records()` is read fresh on every check; a registry that cannot be read grants nothing.
const DIGEST_RE = /^[a-f0-9]{64}$/;
export function registryReviewed(records) {
  return (input) => {
    const model = input?.model;
    if (typeof model !== "string" || !DIGEST_RE.test(model)) return false;
    let all;
    try {
      all = records();
    } catch {
      return false;
    }
    for (const rec of all.values())
      if (
        rec?.file?.sha256 === model &&
        !rec.deleted &&
        typeof rec.actor?.type === "string" &&
        rec.actor.type !== "unknown"
      )
        return true;
    return false;
  };
}

// Jobs run for a harness actor (art-registry pickActor shape). The studio page is
// playdreams-mcp/art-actor.mjs STUDIO_UI_ACTOR; an MCP link runs jobs as Jen only when the host
// itself marked it Jen's link (link-roles.mjs), never on the link's own word.
export const JEN_LINK_ACTOR = Object.freeze({ type: "agent", name: "jen", via: "mcp" });
export function jobActorName(actor) {
  return actor?.type === "human" && actor?.via === "studio-ui" ? { ...STUDIO_UI_ACTOR } : null;
}
export function linkJobActor(hub) {
  return (linkId) =>
    hub.has(linkId) && hub.list().find((l) => l.linkId === linkId)?.role === "jen"
      ? { ...JEN_LINK_ACTOR }
      : null;
}

let hostFacts = null;
/** Blender (blender-bin.mjs preflight) and node:sqlite, discovered once per process. */
export function jobHostFacts() {
  hostFacts ??= (async () => {
    const { blenderPreflight } = await import("./blender-bin.mjs");
    const p = blenderPreflight();
    return { blenderBin: p.ok ? p.bin : null, sqlite: await loadSqlite() };
  })();
  return hostFacts;
}

/** Whether a Blender install is on disk (no process started): shows the toggle while jobs are off. */
export async function blenderPresent() {
  const { candidatePaths } = await import("./blender-bin.mjs");
  const { existsSync } = await import("node:fs");
  return candidatePaths().some((p) => /[\\/]/.test(p) && existsSync(p));
}

/**
 * The studio's Character Studio jobs: started when the Settings toggle is on (and Blender and
 * Node 22.13+ are there), stopped when it goes off. `enable` is project-tabs.mjs
 * enableCharacterJobs; `sync()` re-reads the toggle. Calls are serialised.
 */
export function createStudioJobs({
  studio,
  hub,
  enable,
  readSettings,
  records,
  host = jobHostFacts,
  present = blenderPresent,
  pageActor = jobActorName({ type: "human", via: "studio-ui" }),
}) {
  let stop = null;
  let state = { enabled: false, reason: "off", blender: false };
  let chain = Promise.resolve();
  const step = async () => {
    const settings = readSettings();
    // Toggle off (the default): never start Blender to probe it, only look for an install.
    if (settings?.jobs !== true) {
      state = { enabled: false, reason: "off", blender: Boolean(await present()) };
      if (stop) {
        const s = stop;
        stop = null;
        await s();
      }
      return { ...state };
    }
    const facts = await host();
    state = { ...jobsAvailability({ settings, ...facts }), blender: Boolean(facts.blenderBin) };
    if (state.enabled && !stop)
      stop = await enable(studio, {
        blender: facts.blenderBin,
        reviewed: registryReviewed(records),
        actorForLink: linkJobActor(hub),
        pageActor,
        // Admission re-reads the toggle: a switch-off refuses new jobs before the next sync.
        jobsOn: () => readSettings()?.jobs === true,
      });
    else if (!state.enabled && stop) {
      const s = stop;
      stop = null;
      await s();
    }
    return { ...state };
  };
  const queue = (fn) => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  return {
    availability: () => ({ ...state }),
    sync: () => queue(step),
    stop: () =>
      queue(async () => {
        const s = stop;
        stop = null;
        await s?.();
      }),
  };
}

/**
 * The actor an MCP char_ write runs as: Jen's link (host-marked) stays Jen, keeping a live chat's
 * via/by; any other call is the class the art-actor-gate hook stamped (pd_actor, read by
 * art-actor.mjs actorFor). No stamp (no hook ran) or agent:unknown: null, so the write is refused.
 */
export function mcpJobActor(linkActor, meta, { chat, login } = {}) {
  const who = actorFor({ ...(meta ?? {}), via: "mcp" }, { chat, login });
  const link = meta?.linkId ? linkActor?.(meta.linkId) : null;
  if (link) return who.via === "chat" ? { ...link, via: "chat", by: who.by } : link;
  return who.type === "agent" && who.name === "unknown" ? null : who;
}
