// The harness runs UNITY_EDITOR on the game itself (tests, compile check), so it warns first when that
// editor is another version than the game's. Only major.minor counts (6000.3 and 6000.7 differ).
import nodeFs from "node:fs";
import { join } from "node:path";

const UNITY = /(\d+\.\d+)\.\d+[abfp]\d+/;
/**
 * Unity converts a project it opens, in batch mode without asking. The warning when the editor's
 * path names another version than ProjectVersion.txt, or "" (equal, or the path names none).
 */
export function unityMismatchWarning({ project, unity, fsLike = nodeFs }) {
  let text = "";
  try {
    text = String(
      fsLike.readFileSync(join(project, "ProjectSettings", "ProjectVersion.txt"), "utf8"),
    );
  } catch {
    return "";
  }
  const game = UNITY.exec(/m_EditorVersion:\s*(\S+)/.exec(text)?.[1] ?? "");
  const editor = UNITY.exec(String(unity ?? ""));
  if (!game || !editor || game[1] === editor[1]) return "";
  return `WARNING: this game is on Unity ${game[0]}, but UNITY_EDITOR is Unity ${editor[0]}. Unity converts the project when it opens it. To stay on ${game[0]}, set UNITY_EDITOR in .env to that version.`;
}
