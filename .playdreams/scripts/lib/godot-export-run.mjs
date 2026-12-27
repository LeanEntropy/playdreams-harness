// godot-export-run — runs one Godot export and says what came of it. Godot sometimes crashes while it closes,
// after the app is written. Then it runs once more, and if that crashes too the written app itself decides.
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { longRun } from "./long-run.mjs";

const CRASH_CODES = new Set([
  0xc0000005, // access violation
  0xc0000374, // heap corruption
  0xc0000409, // stack overrun or abort
  0xc000041d, // crash in a callback
  134, // abort and segmentation fault, as a shell gives them
  139,
]);
const CRASH_SIGNALS = new Set(["SIGSEGV", "SIGABRT", "SIGBUS", "SIGILL"]);
export const crashed = ({ code, signal }) =>
  CRASH_CODES.has(code >>> 0) || CRASH_SIGNALS.has(signal);

const END_BYTES = 65_557; // the end record of a .zip and its longest comment

// .apk, .aab and .ipa are .zip files. The list at their end is written last.
function wholeZip(file) {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, END_BYTES));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const at = tail.lastIndexOf("PK\x05\x06", undefined, "latin1");
    if (at < 0 || at + 20 > tail.length) return false;
    const [length, start] = [tail.readUInt32LE(at + 12), tail.readUInt32LE(at + 16)];
    return start === 0xffffffff || start + length <= size - tail.length + at;
  } finally {
    closeSync(fd);
  }
}

/** What is wrong with the output of a build that started at `since`, or null when it is complete. */
export function outputProblem(out, since) {
  const written = (file) => {
    const s = statSync(file, { throwIfNoEntry: false });
    return !!s && s.size > 0 && s.mtimeMs >= since - 2000;
  };
  if (/\.xcodeproj$/i.test(out))
    return written(path.join(out, "project.pbxproj")) ? null : "the Xcode project is not complete";
  if (!written(out)) return "this run did not write the app";
  if (/\.(apk|aab|ipa|zip)$/i.test(out)) return wholeZip(out) ? null : "the written app is cut off";
  if (!/\.html$/i.test(out)) return null;
  const lost = [".js", ".wasm", ".pck"].filter(
    (ext) => !written(out.replace(/\.html$/i, () => ext)),
  );
  return lost.length ? `the web build has no complete ${lost.join(", ")} file` : null;
}

const named = (r) => (r.code ? `exit code ${r.code >>> 0}` : r.signal);

/**
 * Run `start()` (it spawns Godot) until it ends. → the result of longRun, plus `note` when Godot crashed, and
 * `code: 0` when the app is complete although Godot crashed twice. `out` is what the export writes.
 */
export async function godotExport({ start, out, say = () => {}, ...run }) {
  const once = async () => {
    const since = Date.now();
    try {
      return { ...(await longRun(start(), { say, ...run })), since };
    } catch (error) {
      return { error, output: "" };
    }
  };
  const first = await once();
  if (!crashed(first)) return first;
  const when = outputProblem(out, first.since) ? "" : " while closing, after the app was written";
  say(`Godot crashed (${named(first)})${when}. Trying once more`);
  const again = await once();
  if (!crashed(again))
    return {
      ...again,
      note: `Godot crashed at the first try (${named(first)}), not at the second`,
    };
  const problem = outputProblem(out, again.since);
  if (problem) return { ...again, note: `Godot crashed twice (${named(again)}): ${problem}` };
  const note = `Godot crashed twice while closing (${named(again)}). The app was written before that and is complete`;
  return { ...again, code: 0, signal: null, note };
}
