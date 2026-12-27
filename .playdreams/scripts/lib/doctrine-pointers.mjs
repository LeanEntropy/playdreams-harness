// DOCTRINE POINTERS (MCP & tokens plan M5.2, rule E8): the doctrine's "On-demand doctrine" section
// names, one line per file, an on-demand file under .playdreams/agent-extensions/ and the sections it
// holds:
//
//   - `_gotchas.md` — § Game directory · § Engine gate · § Shared tree
//
// A pointer that leads nowhere is a lost rule, so this checks it on the files the project actually
// loads: the active doctrine (and the engine manual it imports) and the active target files, never a `.harness-new` sidecar. Two
// problems: the file is missing, or it lacks a heading for a section the pointer names. Pure parse +
// an injectable fs; preflight.mjs prints the result.
import nodeFs from "node:fs";
import { join } from "node:path";
import { ENGINE_MANUAL } from "./engine-manual.mjs";

export const DOCTRINE_REL = ".playdreams/harness-doctrine.md";
export const POINTER_DIR = ".playdreams/agent-extensions";
const POINTER_RE = /^- `(_[\w.-]+\.md)` — (§ .+)$/;

/** Pointer lines of a doctrine text -> [{ file, sections: [name] }]. */
export function parsePointers(doctrineText) {
  const out = [];
  for (const line of String(doctrineText).replace(/\r\n/g, "\n").split("\n")) {
    const m = POINTER_RE.exec(line.trimEnd());
    if (!m) continue;
    const sections = m[2]
      .split("·")
      .map((s) => s.trim().replace(/^§\s*/, "").trim())
      .filter(Boolean);
    out.push({ file: m[1], sections });
  }
  return out;
}

/** Heading texts (any level) of a markdown text. */
export function headingsOf(text) {
  const out = new Set();
  for (const line of String(text).replace(/\r\n/g, "\n").split("\n")) {
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.add(m[1].trim());
  }
  return out;
}

/**
 * Problems with the doctrine's pointers in the project at `root` -> [string]. Empty when the doctrine
 * is absent or names no pointer (an older, full doctrine holds every rule itself).
 */
export function pointerProblems(root = process.cwd(), fsLike = nodeFs) {
  const read = (rel) => {
    try {
      return String(fsLike.readFileSync(join(root, rel), "utf8"));
    } catch {
      return null;
    }
  };
  const doctrine = read(DOCTRINE_REL);
  if (doctrine === null) return [];
  const problems = [];
  if (/^@\S*engine-manual\.md\s*$/m.test(doctrine) && read(ENGINE_MANUAL) === null)
    problems.push(
      `${ENGINE_MANUAL}: missing (the doctrine imports it) — run node .playdreams/scripts/projection-build.mjs`,
    );
  for (const { file, sections } of parsePointers(doctrine)) {
    const rel = `${POINTER_DIR}/${file}`;
    const text = read(rel);
    if (text === null) {
      problems.push(`${rel}: missing (the doctrine points to it)`);
      continue;
    }
    const have = headingsOf(text);
    for (const s of sections)
      if (!have.has(s)) problems.push(`${rel}: no "${s}" section (the doctrine points to it)`);
  }
  return problems;
}
