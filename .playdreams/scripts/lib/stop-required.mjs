// Track intent and live registration must stay independent. Removing a hook from
// a project's settings cannot change whether that project needs the hook.
import fs from "node:fs";
import { join } from "node:path";
import { hookFileOf, parseSettingsText, SETTINGS_REL } from "../settings-hooks-merge.mjs";
import { stopHooksOff } from "./dev-repo-stop-off.mjs";
import { readTrack, stockSettingsFor, trackSeedRel } from "./engine-track.mjs";
import { resolveProjectEngine } from "./game-dir-config.mjs";

const DISPATCHER = "stop-dispatch.mjs";

function hasDispatcher(settings) {
  const groups = settings?.hooks?.Stop;
  if (!Array.isArray(groups)) return false;
  return groups.some(
    (group) =>
      Array.isArray(group?.hooks) &&
      group.hooks.some(
        (entry) => entry?.type === "command" && hookFileOf(entry.command) === DISPATCHER,
      ),
  );
}

export function stopRequired(root) {
  if (stopHooksOff(join(root, ".playdreams/hooks", DISPATCHER), root, root, fs)) return false;
  const engine = resolveProjectEngine(root);
  if (!engine) return false;
  // Without a separate track seed, stockSettingsFor falls back to the LIVE
  // settings in an install. Pin the production default against the release
  // source in stop-required.test.mjs instead. Never infer intent from that copy.
  if (!trackSeedRel(readTrack(fs, root, engine), engine, SETTINGS_REL))
    return engine === "godot" || engine === "unity";
  try {
    return hasDispatcher(stockSettingsFor(fs, root, engine).stock);
  } catch {
    return false;
  }
}

export function stopRegistered(root) {
  try {
    return hasDispatcher(
      parseSettingsText(fs.readFileSync(join(root, SETTINGS_REL), "utf8")).value,
    );
  } catch {
    return false;
  }
}
