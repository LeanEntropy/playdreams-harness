// insight-note-input — `--note-file <path>` / `--stdin` for harness-insights.mjs. Shells expand
// `$` in arguments (PowerShell turns "$0.04/image" into "/image"), so the note text is read from a
// file or stdin instead of argv. The text becomes the observation; a line that is exactly `---`
// splits it, and the part after it is the suggestion. Remaining positionals (severity) still come
// from argv. Pure apart from the injected readers.
import { readFileSync } from "node:fs";

export function splitNote(text) {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((l) => l.trim() === "---");
  const obs = (at === -1 ? lines : lines.slice(0, at)).join("\n").trim();
  const sug =
    at === -1
      ? ""
      : lines
          .slice(at + 1)
          .join("\n")
          .trim();
  if (!obs) throw new Error("note text is empty");
  // Always two slots, so a trailing severity positional is never read as the suggestion.
  return [obs, sug];
}

// argv = [category, ...rest]. Returns argv with the note inserted as the first positionals after
// the category, or argv unchanged when neither flag is present.
export function withNoteInput(
  argv,
  { readFile = (p) => readFileSync(p, "utf8"), readStdin = () => readFileSync(0, "utf8") } = {},
) {
  const a = [...argv];
  let text = null;
  const fileAt = a.indexOf("--note-file");
  if (fileAt !== -1) {
    const p = a[fileAt + 1];
    if (!p || p.startsWith("--")) throw new Error("--note-file requires a path");
    text = readFile(p);
    a.splice(fileAt, 2);
  }
  const stdinAt = a.indexOf("--stdin");
  if (stdinAt !== -1) {
    if (text !== null) throw new Error("use --note-file or --stdin, not both");
    text = readStdin();
    a.splice(stdinAt, 1);
  }
  if (text === null) return a;
  const [cmd, ...rest] = a;
  return [cmd, ...splitNote(text), ...rest];
}

// CLI wrapper: a bad note (missing path, both flags, empty text) is a clean exit 2.
export function noteArgvOrExit(argv) {
  try {
    return withNoteInput(argv);
  } catch (err) {
    console.error(`[insight] ${err.message}`);
    process.exit(2);
  }
}
