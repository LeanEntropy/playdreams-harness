// The NON-BLOCKING D4 advisory of the GDScript write-time hook (hooks/validate-gdscript.mjs): a
// synchronous FIRST scene transition inside a boot/autoload `_ready()` body (blank screen on Android).
import { stripGdComments } from "./gdscript-comments.mjs";

// Leading-whitespace width of a line (tabs and spaces each count as one unit).
function leadIndent(line) {
  const m = /^[\t ]*/.exec(line);
  return m ? m[0].length : 0;
}

// Advisory (Android defect D4): a synchronous FIRST scene transition during SceneTree setup. A
// `change_scene_to_file()` / `change_scene_to_packed()` called directly inside a `func _ready()`
// body — with no `await ...process_frame` before it and not via `.call_deferred` — is silently
// dropped while the tree is still mid-`add_child`. Best-effort, never blocks, fails open.
// Returns [{ line }] (1-based).
export function detectBootSceneTransition(code) {
  try {
    if (!code || typeof code !== "string") return [];
    const SYNC_CALL = /\bchange_scene_to_(?:file|packed)\s*\(/;
    const AWAIT_FRAME = /\bawait\b.*\bprocess_frame\b/;
    const READY_DECL = /^[\t ]*func\s+_ready\s*\(/;
    const lines = stripGdComments(code).split("\n");
    const findings = [];
    for (let i = 0; i < lines.length; i++) {
      if (!READY_DECL.test(lines[i])) continue;
      const baseIndent = leadIndent(lines[i]);
      let awaitedFrame = false;
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (line.trim() === "") continue;
        if (leadIndent(line) <= baseIndent) break;
        if (AWAIT_FRAME.test(line)) {
          awaitedFrame = true;
          continue;
        }
        if (!awaitedFrame && SYNC_CALL.test(line) && !line.includes("call_deferred")) {
          findings.push({ line: j + 1 });
        }
      }
    }
    return findings;
  } catch {
    return [];
  }
}

export function bootTransitionReason(findings) {
  const lineList = findings.map((f) => f.line).join(", ");
  const s = findings.length > 1 ? "s" : "";
  return [
    `WARN (boot-scene-transition): synchronous scene transition in _ready() (line${s} ${lineList}) may be dropped during SceneTree setup.`,
    "  A change_scene_to_file()/change_scene_to_packed() called directly in a boot/autoload _ready() runs while the",
    "  tree is still mid-add_child; the engine-internal remove_child of the outgoing node is silently dropped, so the",
    "  app can stick on the boot scene's clear-color — a BLANK SCREEN on real devices (Android D4), invisible in-editor.",
    "  Fix: defer the FIRST transition one idle frame — `await get_tree().process_frame` before the call (check the",
    "  returned Error), OR `get_tree().change_scene_to_file.call_deferred(path)`. Only the first transition during tree",
    "  setup is at risk; later ones from a tween/timer/callback already run in the main loop. Advisory only — not blocking.",
  ].join("\n");
}
