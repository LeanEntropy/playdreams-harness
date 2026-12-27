// listed-commands — which .claude/commands/*.md a project gets. A command that cannot work in the
// project is not installed, so Claude Code does not list it:
//   - HARNESS_COPY_COMMANDS run from a copy of the harness, on another project's path
//   - a command one engine owns (engineOwnerOf in engine-files.mjs: /upgrade-engine is Godot's)
//   - on an engine with a track.json (web), every command the track does not list
// `"commands": { "showAll": true }` in .playdreams/config.json installs them all. install-into.mjs
// (install, update, engine switch) and engine-track.mjs (a switch to web) both ask here.
import nodeFs from "node:fs";
import { engineOwnerOf } from "./engine-files.mjs";
import { trackShipsCommand } from "./engine-track.mjs";
import { findPrivateOverlay } from "./private-overlay.mjs";

export const HARNESS_COPY_COMMANDS = new Set([
  ".claude/commands/install-to-existing-game.md",
  ".claude/commands/test-existing-game.md",
]);

const isCommand = (rel) => /^\.claude\/commands\/[^/]+$/.test(rel);

/** Does this project's setting ask for command `rel`, whatever engine owns it? Only `true` does. */
export const forcedCommand = (rel, config) => isCommand(rel) && config?.commands?.showAll === true;

/**
 * Does the project at `targetRoot` get `rel`, as far as this file decides? True for every path that
 * is not a command. The harness's own dev checkout keeps the commands that run from it.
 */
export function shipsCommand(rel, { track = null, config = null, targetRoot, fsLike = nodeFs }) {
  if (!isCommand(rel) || forcedCommand(rel, config)) return true;
  if (HARNESS_COPY_COMMANDS.has(rel)) return Boolean(findPrivateOverlay(targetRoot, { fsLike }));
  return trackShipsCommand(track, rel);
}

const slash = (rel) => `/${rel.replace(/^.*\//, "").replace(/\.md$/, "")}`;

/** The one line that names what an install took off the list (null when nothing was on it). */
export function hiddenCommandsLine(report, { dryRun = false } = {}) {
  const ours = (rel) => HARNESS_COPY_COMMANDS.has(rel) || (isCommand(rel) && engineOwnerOf(rel));
  const pick = (...lists) => lists.flat().filter(ours).map(slash).sort().join(", ");
  const removed = pick(report.removed, report.engineForeignRemoved);
  const kept = pick(report.retiredKept, report.engineForeignKept);
  if (!removed && !kept) return null;
  const did = [
    removed && `${dryRun ? "would remove" : "removed"} ${removed}`,
    kept && `kept your edited ${kept}`,
  ].filter(Boolean);
  return `[install] commands that do not work in this project: ${did.join("; ")}. To list every command, set commands.showAll to true in .playdreams/config.json`;
}
