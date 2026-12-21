// THE ENGINE TRACK: what an engine's project is composed of, beyond its MCP fragment.
//
// An engine MAY ship `.playdreams/engines/<engine>/track.json`. Today only `web` does, and it is
// how the web track stays near-vanilla Claude Code: its own `.claude/settings.json` (three hook
// families, no gates), a slim CLAUDE.md, a short command list and a short projection list. An
// engine WITHOUT a track.json (godot, unity) is composed exactly as before — every function here
// returns the "no change" answer for it, which is what keeps production byte-identical.
//
// track.json keys (all optional):
//   seeds       { "<seed rel>": "<file under engines/<engine>/>" } — replaces that seed's source
//   commands    [".claude/commands basenames this track ships"] — any other command is not shipped
//   skills / agents / contexts   [names] — the only canonical sources projected into .claude/
//   dropPlugins ["<plugin id>"] — enabledPlugins keys the harness turned on and this track does not
//
// LEAF module: node builtins plus mcp-build's pure composer, so settings-hooks-merge, install-into
// and projection-build can all import it without a cycle.
import nodePath from "node:path";
import { composeMcp } from "../mcp-build.mjs";
import { readBridgeAdapters, resolveBridge, withEditorBridge } from "./editor-bridge.mjs";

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

/** False only for a .claude/commands file the track does not list. Everything else ships. */
export function trackShipsCommand(track, rel) {
  const m = /^\.claude\/commands\/([^/]+)$/.exec(norm(rel));
  if (!track || !m || !Array.isArray(track.commands)) return true;
  return track.commands.includes(m[1]);
}

/**
 * The bytes this track installs for `rel` instead of the stock source, or null. `.mcp.json` is
 * composed (base + engine fragment, honouring the fragment's `base` opt-out); a `seeds` entry is
 * read from the engine dir. Without a track this is always null.
 */
export function trackSource(fsLike, sourceRoot, engine, track, rel) {
  if (!track) return null;
  const read = (p) => fsLike.readFileSync(nodePath.join(sourceRoot, p), "utf8");
  if (norm(rel) === ".mcp.json") {
    const composed = composeMcp(
      JSON.parse(read(".playdreams/mcp-base.json")),
      JSON.parse(read(`.playdreams/engines/${engine}/mcp.json`)),
    );
    // A fresh seed carries the engine's default editor bridge, if it has one.
    const adapters = readBridgeAdapters(sourceRoot, { fsLike });
    const bridge = resolveBridge({ engine }, adapters, engine).adapter;
    return `${JSON.stringify(withEditorBridge(composed, adapters, bridge), null, 2)}\n`;
  }
  const seed = trackSeedRel(track, engine, rel);
  return seed ? read(seed) : null;
}

/**
 * The settings a merge must treat as the harness's truth for this engine. `authoritative` is true
 * when the engine ships its own settings: every harness-owned hook entry it does not list is then
 * REMOVED (a shipped file is no longer proof the wiring is wanted), and `dropPlugins` are removed.
 */
export function stockSettingsFor(fsLike, root, engine) {
  const track = readTrack(fsLike, root, engine);
  const rel = trackSeedRel(track, engine, ".claude/settings.json");
  const stock = JSON.parse(
    fsLike.readFileSync(nodePath.join(root, rel ?? ".claude/settings.json"), "utf8"),
  );
  return { stock, authoritative: Boolean(rel), dropPlugins: rel ? list(track.dropPlugins) : [] };
}

/** Remove `ids` from target.enabledPlugins (in place). Returns the ids actually removed. */
export function dropEnabledPlugins(target, ids) {
  const ep = target?.enabledPlugins;
  if (!ep || typeof ep !== "object" || Array.isArray(ep)) return [];
  const gone = ids.filter((id) => Object.hasOwn(ep, id));
  for (const id of gone) delete ep[id];
  if (gone.length && Object.keys(ep).length === 0) delete target.enabledPlugins;
  return gone;
}

const SKILL_RE = /^\.playdreams\/(?:engines\/[^/]+\/)?skills\/([^/]+)\//;
const CONTEXT_RE = /^\.playdreams\/(?:engines\/[^/]+\/)?contexts\/([^/]+)$/;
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
    m = CONTEXT_RE.exec(s);
    if (m) return list(track.contexts).includes(m[1]);
    return true;
  });
}

// Where a slim track CLAUDE.md starts its harness-owned part. Everything above it is the game's.
export const TRACK_CLAUDE_MARKER = "<!-- TRACK REGION";
const DOCTRINE_HEADINGS = /^## (Model routing|Operating manual)\b/m;

/**
 * The slim track CLAUDE.md for an existing one: the project's game region (everything above the
 * doctrine headings, or above an earlier track marker) kept byte for byte, the track's harness
 * part appended. null when the existing file has neither shape — the caller must not guess.
 */
export function slimClaudeMd(existing, template) {
  const text = String(existing ?? "");
  const tpl = String(template);
  const tplAt = tpl.indexOf(TRACK_CLAUDE_MARKER);
  if (tplAt < 0) return null;
  const at = text.indexOf(TRACK_CLAUDE_MARKER);
  const cut = at >= 0 ? at : text.search(DOCTRINE_HEADINGS);
  if (cut < 0) return null;
  return `${text.slice(0, cut).replace(/\s+$/, "")}\n\n${tpl.slice(tplAt)}`;
}

/**
 * The inverse of slimClaudeMd, for leaving a track: the game region above the track marker kept
 * byte for byte, the stock template's doctrine part (from its first doctrine heading) appended.
 * The existing text unchanged when it has no track marker; null when the template has no
 * doctrine heading — the caller must not guess.
 */
export function stockClaudeMd(existing, template) {
  const text = String(existing ?? "");
  const tpl = String(template);
  const at = text.indexOf(TRACK_CLAUDE_MARKER);
  if (at < 0) return text;
  const cut = tpl.search(DOCTRINE_HEADINGS);
  if (cut < 0) return null;
  return `${text.slice(0, at).replace(/\s+$/, "")}\n\n${tpl.slice(cut)}`;
}
