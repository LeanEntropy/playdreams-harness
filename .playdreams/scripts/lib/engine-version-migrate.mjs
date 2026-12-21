// POST-UPDATE MIGRATION: a legacy top-level config.json `engineVersion` moves under its engine,
// `engineVersions: { <engine>: <version> }` (lib/engine-version.mjs). Kept when valid for the
// project's engine, otherwise dropped (web + "4.7" -> engineVersions {}; there is no default) — except
// a below-floor value ("4.5" on Godot), which is left in place and reported (skipped: "below-floor").
// Byte-preserving: only the legacy line is rewritten, so every other key, the indentation and the
// EOL stay as they were; a config that also holds engineVersions is re-serialized in its own indent.
// A config with no legacy key, no known engine, or that does not parse is left alone, so a second
// run writes nothing. Never throws.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  classifyVersion,
  isKnownEngine,
  isValidVersion,
  withEngineVersion,
} from "./engine-version.mjs";

export const CONFIG_REL = ".playdreams/config.json";
const LEGACY_LINE =
  /^([ \t]*)"engineVersion"([ \t]*):([ \t]*)("(?:[^"\\\r\n]|\\.)*"|null|true|false|-?\d[\d.eE+-]*)/gm;

/** → { text, changed, skipped? } for one config.json text. */
export function migrateConfigText(text, opts = {}) {
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch {
    return { text, changed: false, skipped: "unparseable" };
  }
  if (cfg === null || typeof cfg !== "object" || Array.isArray(cfg) || !("engineVersion" in cfg))
    return { text, changed: false, skipped: "no-legacy-key" };
  const engine = cfg.engine;
  if (!isKnownEngine(engine)) return { text, changed: false, skipped: "no-engine" };
  // A below-floor legacy value is left for the user to fix, never dropped.
  const stored = cfg.engineVersions?.[engine];
  if (
    !isValidVersion(engine, stored, opts) &&
    classifyVersion(engine, cfg.engineVersion, opts) === "below-floor"
  )
    return { text, changed: false, skipped: "below-floor" };
  const version = isValidVersion(engine, stored, opts)
    ? stored
    : isValidVersion(engine, cfg.engineVersion, opts)
      ? cfg.engineVersion
      : null;
  const next = withEngineVersion(cfg, engine, version, opts);
  const hits = [...text.matchAll(LEGACY_LINE)];
  if (!("engineVersions" in cfg) && hits.length === 1) {
    const [whole, indent, before, after] = hits[0];
    const value =
      version === null ? "{}" : `{ ${JSON.stringify(engine)}: ${JSON.stringify(version)} }`;
    const out = `${text.slice(0, hits[0].index)}${indent}"engineVersions"${before}:${after}${value}${text.slice(hits[0].index + whole.length)}`;
    try {
      if (isDeepStrictEqual(JSON.parse(out), next)) return { text: out, changed: true };
    } catch {
      /* fall through to the re-serialization */
    }
  }
  const indent = /^\{\r?\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const body = JSON.stringify(next, null, indent).replace(/\n/g, () => eol);
  return { text: `${body}${eol}`, changed: true };
}

/** Migrate `<root>/.playdreams/config.json` in place. → { changed, skipped? }. Never throws. */
export function migrateEngineVersionConfig(root, { fsLike = nodeFs } = {}) {
  const p = nodePath.join(root, CONFIG_REL);
  try {
    if (!fsLike.existsSync(p)) return { changed: false, skipped: "no-config" };
    const text = String(fsLike.readFileSync(p, "utf8"));
    const r = migrateConfigText(text, { root, fsLike });
    if (r.changed && r.text !== text) fsLike.writeFileSync(p, r.text);
    return { changed: r.changed && r.text !== text, skipped: r.skipped };
  } catch {
    return { changed: false, skipped: "error" };
  }
}
