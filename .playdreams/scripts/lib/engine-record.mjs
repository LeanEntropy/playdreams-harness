// A WRONG RECORD: the game's own file (project.godot) and the installed Godot agree on a version, but
// the harness's records (scope-state, config.json) name another one. Older harness versions wrote
// such records by themselves at session start. Correcting one changes no game file and needs no
// verification run. It is still the user's yes: wrongRecord only looks, fixRecord writes.
import nodeFs from "node:fs";
import { join } from "node:path";
import { gameFileVersion, reconcileVersionStores } from "../engine-reconcile.mjs";
import { parseEngineVersion } from "./engine-version.mjs";

const json = (path, fsLike) => {
  try {
    return JSON.parse(String(fsLike.readFileSync(path, "utf8")));
  } catch {
    return null;
  }
};
const minor = (v) => (typeof v === "string" && parseEngineVersion("godot", v)?.key) || null;

/** { game, record } when the game's file and `installed` agree and a record does not, else null. */
export function wrongRecord({ root, installed, fsLike = nodeFs }) {
  const game = gameFileVersion(root, fsLike);
  if (!game || game !== installed) return null;
  const s = json(join(root, ".playdreams/var/state/scope-state.json"), fsLike)?.engine;
  const c = json(join(root, ".playdreams/config.json"), fsLike);
  // An unresolved engine gate still holds the harness's seed: no record of a decision.
  const records = [
    s?.engineGate === "resolved" ? s.engineVersion : null,
    c?.engineVersions?.godot ?? (c?.engine === "godot" ? c.engineVersion : null),
  ];
  const record = records.map(minor).find((v) => v && v !== game);
  return record ? { game, record } : null;
}

const facts = (w) =>
  `The harness recorded Godot ${w.record} for this game, but the game's files and this computer are on Godot ${w.game}.`;
const HOW =
  "/upgrade-engine --fix-record; it takes a moment, runs no tests and changes no game file";

export const wrongRecordText = (w) =>
  `${facts(w)} Nothing was changed. Say yes to correct the record (${HOW}).`;
export const wrongRecordContext = (w) =>
  `[engine] ${wrongRecordText(w)} Claude: ask the user first. This is shown once; /game-status keeps showing it.`;
export const wrongRecordStatusLine = (w) =>
  w ? `engine record: ${facts(w)} To correct the record: ${HOW}.` : "";

/** Bring every record to the version the game's file and the installed Godot agree on. */
export function fixRecord({ root, installed, fsLike = nodeFs }) {
  const no = (message) => ({ ok: false, message });
  const game = gameFileVersion(root, fsLike);
  if (!game) return no("project.godot names no Godot version, so there is nothing to correct to.");
  if (game !== installed)
    return no(
      `the game's files are on Godot ${game}, but GODOT_BIN is Godot ${installed ?? "(not found)"}. The record is only corrected when both agree. Nothing was changed.`,
    );
  const r = reconcileVersionStores({ root, majorMinor: game, allowDowngrade: true, fsLike });
  if (r.refused || r.failed) return no(r.refused || r.failed);
  return {
    ok: true,
    message: r.changed.length
      ? `the record now says Godot ${game}, like the game's files and this computer (${r.changed.join(", ")}). No check was needed and no game file changed.`
      : `the record already says Godot ${game}.`,
  };
}
