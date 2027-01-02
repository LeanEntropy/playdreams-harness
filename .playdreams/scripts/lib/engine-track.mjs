// THE ENGINE TRACK: what an engine's project is composed of, beyond its tool servers.
//
// An engine MAY ship `.playdreams/engines/<engine>/track.json`. Today only `web` does: a short command
// list and a short skill list. For an engine WITHOUT one (godot, unity) every function here returns
// the "no change" answer.
//
// track.json keys (all optional):
//   seeds     { "<command rel>": "<file under engines/<engine>/>" } — replaces that command's source
//   commands  [".playdreams/commands basenames this track ships"] — any other command is not shipped
//   skills / agents   [names] — the only sources made into skills
//
// LEAF module: node builtins only.
import nodePath from "node:path";

const norm = (p) => String(p).replaceAll("\\", "/");
const list = (v) => (Array.isArray(v) ? v : []);

export const trackRel = (engine) => `.playdreams/engines/${engine}/track.json`;

/** The engine's parsed track.json, or null (no track, unreadable, or no/odd engine name). */
export function readTrack(fsLike, root, engine) {
  if (typeof engine !== "string" || !/^[\w-]+$/.test(engine)) return null;
  try {
    return JSON.parse(fsLike.readFileSync(nodePath.join(root, trackRel(engine)), "utf8"));
  } catch {
    return null;
  }
}

/** The repo-relative file that replaces seed `rel` on this track, or null (the stock source). */
export function trackSeedRel(track, engine, rel) {
  const s = track?.seeds?.[norm(rel)];
  return typeof s === "string" ? `.playdreams/engines/${engine}/${s}` : null;
}

/** False only for a .playdreams/commands file the track does not list. Everything else ships. */
export function trackShipsCommand(track, rel) {
  const m = /^\.playdreams\/commands\/([^/]+)$/.exec(norm(rel));
  if (!track || !m || !Array.isArray(track.commands)) return true;
  return track.commands.includes(m[1]);
}

/** The bytes this track installs for `rel` instead of the stock source, or null. */
export function trackSource(fsLike, sourceRoot, engine, track, rel) {
  const seed = trackSeedRel(track, engine, rel);
  return seed ? fsLike.readFileSync(nodePath.join(sourceRoot, seed), "utf8") : null;
}

const SKILL_RE = /^\.playdreams\/(?:engines\/[^/]+\/)?skills\/([^/]+)\//;
const PERSONA_RE = /^\.playdreams\/(engines\/[^/]+\/)?personas\/([^/]+)\/agent\.md$/;

/**
 * Canonical sources narrowed to the track's lists. An engine persona overlay
 * (engines/<e>/personas/<name>/agent.md) replaces the cross-engine persona of the same name.
 * No track -> the sources unchanged.
 */
export function filterTrackSources(sources, track) {
  if (!track) return sources;
  const overlays = new Set(
    sources.map((s) => PERSONA_RE.exec(norm(s))).flatMap((m) => (m?.[1] ? [m[2]] : [])),
  );
  return sources.filter((raw) => {
    const s = norm(raw);
    let m = PERSONA_RE.exec(s);
    if (m) return list(track.agents).includes(m[2]) && (Boolean(m[1]) || !overlays.has(m[2]));
    m = SKILL_RE.exec(s);
    if (m) return list(track.skills).includes(m[1]);
    return true;
  });
}
