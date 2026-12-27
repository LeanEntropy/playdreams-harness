// engine-manual — the project's engine rules, one generated file: .claude/engine-manual.md, built
// from .playdreams/engines/<engine>/doctrine.md. The common manual (.playdreams/harness-doctrine.md)
// imports it and both plan skills name it. A project holds its own engine's part; the harness repo,
// or a project with no engine recorded, holds every part, one heading each. Web ships its own
// CLAUDE.md and has no part, so it gets no file. projection-build.mjs writes and checks it;
// install-held-group.mjs writes it before a new common manual lands.
// Leaf module (builtins + engine-files): the installer and the edit guard import it without a cycle.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { ENGINES } from "./engine-files.mjs";

export const ENGINE_MANUAL = ".claude/engine-manual.md";
export const COMMON_MANUAL = ".playdreams/harness-doctrine.md";
export const engineManualSource = (engine) => `.playdreams/engines/${engine}/doctrine.md`;
const SOURCE_RE = /^\.playdreams\/engines\/[^/]+\/doctrine\.md$/;
export const isEngineManualSource = (rel) => SOURCE_RE.test(rel);

/** The first line of every generated .claude/ file: which source it came from. */
export const markerFor = (canonicalRelPath) =>
  `<!-- GENERATED from ${canonicalRelPath} -- do not edit here; run \`node .playdreams/scripts/projection-build.mjs\` after editing the canonical. -->`;

/**
 * { sources: [rel], text } for the project at `root`, or null when no engine part is there.
 * engines: null = every part on disk.
 */
export function engineManual({ fsLike = nodeFs, root, engines = null }) {
  const sources = ENGINES.filter((e) => !engines || engines.includes(e))
    .map(engineManualSource)
    .filter((rel) => fsLike.existsSync(nodePath.join(root, rel)));
  if (!sources.length) return null;
  const parts = sources.map((rel) => {
    const body = String(fsLike.readFileSync(nodePath.join(root, rel), "utf8"));
    const eol = body.includes("\r\n") ? "\r\n" : "\n";
    return { eol, text: `${markerFor(rel)}${eol}${eol}${body}` };
  });
  return { sources, text: parts.map((p) => p.text).join(parts[0].eol) };
}

/**
 * The installer's write, just before a new common manual lands: a manual that imports the file never
 * exists without it. The projection runs later and writes the same bytes. A fresh install's config
 * may not name its engine yet, but then only that engine's part was copied. Never throws: the
 * update goes on, says so, and the turn-end drift check keeps reporting the missing file.
 */
export function writeEngineManual({ fsLike = nodeFs, root, log = console.log }) {
  try {
    let engine = null;
    try {
      const cfg = nodePath.join(root, ".playdreams", "config.json");
      engine = JSON.parse(String(fsLike.readFileSync(cfg, "utf8"))).engine;
    } catch {
      /* no readable config: every part on disk */
    }
    const m =
      (engine && engineManual({ fsLike, root, engines: [engine] })) ||
      engineManual({ fsLike, root });
    if (!m) return;
    const out = nodePath.join(root, ENGINE_MANUAL);
    fsLike.mkdirSync(nodePath.dirname(out), { recursive: true });
    fsLike.writeFileSync(out, m.text);
  } catch (e) {
    log(
      `[install] ${ENGINE_MANUAL} was not written (${e?.message ?? e}). The manual imports it. Run: node .playdreams/scripts/projection-build.mjs`,
    );
  }
}
