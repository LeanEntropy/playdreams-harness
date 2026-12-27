// The one gate for tests that start a real Godot. Asking for them (PD_GODOT_LIVE=1, or naming an
// engine in GODOT_BIN / GODOT_EDITOR_PATH) and having no engine there is a FAILURE that names the
// path: a skip would read as "proved". Not asking stays an ordinary skip, with its reason.
import { statSync } from "node:fs";
import { context } from "./env-path-detect-editors.mjs";
import { resolveGodotBin } from "./godot-bin.mjs";

/** { bin, skip }. `optIn`: the test is slow, so an engine alone does not start it. */
export function liveGodot({ env = process.env, onPath, optIn = true } = {}) {
  const find = onPath ?? context({ env }).onPath;
  const asked = env.PD_GODOT_LIVE === "1";
  const name = ["GODOT_BIN", "GODOT_EDITOR_PATH"].find((k) => env[k]?.trim());
  const named = resolveGodotBin({ env, onPath: find });
  // A bare command name (`godot`) is looked up; anything else must be a file, as written.
  const there = (p) => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
  const bin = named && (/[\\/]/.test(named) ? (there(named) ? named : null) : find(named));
  if (!bin && name)
    throw new Error(
      `${name} is set to ${env[name].trim()}, but there is no Godot there. Fix the path, or unset it to skip the live tests.`,
    );
  if (!bin && asked)
    throw new Error(
      "PD_GODOT_LIVE=1 asks for the live Godot tests, but GODOT_BIN is not set and there is no Godot on PATH.",
    );
  if (optIn && !asked)
    return { bin, skip: "set PD_GODOT_LIVE=1 (and GODOT_BIN) to run the live Godot proof" };
  return { bin, skip: bin ? false : "no Godot found (set GODOT_BIN, or put godot on PATH)" };
}
