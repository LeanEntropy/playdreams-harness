// Is this document one that agents load by themselves (CLAUDE.md, a skill, an agent, a command)? What
// it says is acted on, so the guards don't treat it as a mere note. Pure, no fs.
import { posix } from "node:path";

const NAME = /^(?:claude|agents|gemini|skill|memory)(?:\.\w+)?\.(?:md|markdown)$/i;
const FOLDER =
  /^(?:skills|agents|commands|contexts|personas|agent-extensions|rules|instructions|procedures|hooks)$/i;

const isDocument = (path) => /\.(?:md|markdown)$/i.test(path);

export function loadedByAgents(path) {
  const parts = posix.normalize(String(path).replaceAll("\\", "/")).split("/");
  const name = parts.pop();
  // A dot folder (.claude, .playdreams, .github, .cursor) holds what tools read by themselves.
  return NAME.test(name) || parts.some((p) => FOLDER.test(p) || /^\.(?!\.?$)/.test(p));
}

/** A note: a document no agent loads by itself. */
export const isNote = (path) => isDocument(path) && !loadedByAgents(path);
