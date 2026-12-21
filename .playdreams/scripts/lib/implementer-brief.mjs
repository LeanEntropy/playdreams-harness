// The implementer / reviewer BRIEF (agent-structure plan 4.3; owner decision D1: a general worker
// plus a brief now, an engineering role only after an A/B test shows a gain). Pure text assembly and
// the flag; the hook core (hooks/implementer-brief.mjs) decides WHICH dispatch gets it, the CLI
// (scripts/implementer-brief.mjs) prints it for Codex and other runtimes without SubagentStart.
//
// FLAG: ON by default since plan 4.6 (gate 4.5 passed); it stays as the emergency OFF switch. Env
// HARNESS_IMPLEMENTER_BRIEF=0/false/off disables it and wins over config (1/true/on forces it on);
// otherwise `.playdreams/config.json` `implementerBrief.enabled: false` disables it for the project.
//
// The sentinels wrap the brief so a prompt that already CARRIES it (pasted CLI output, the Codex
// path) is never given it twice.
import nodeFs from "node:fs";
import { join } from "node:path";
import { readConfig } from "./game-dir-config.mjs";

export const BRIEF_ENV = "HARNESS_IMPLEMENTER_BRIEF";
export const BRIEF_KINDS = ["implementer", "reviewer"];
export const BRIEF_FILES = {
  implementer: ".playdreams/agent-extensions/_implementer-brief.md",
  reviewer: ".playdreams/agent-extensions/_reviewer-brief.md",
};
export const GODOT_DIGEST =
  ".playdreams/engines/godot/agent-extensions/_godot-implementer-digest.md";

const ON = new Set(["1", "true", "on", "yes"]);
const OFF = new Set(["0", "false", "off", "no"]);

/** True unless the brief is switched off for this project (env wins over config). Never throws. */
export function briefFlagOn({ env = process.env, root = "." } = {}) {
  const v = String(env?.[BRIEF_ENV] ?? "")
    .trim()
    .toLowerCase();
  if (ON.has(v)) return true;
  if (OFF.has(v)) return false;
  try {
    return readConfig(root)?.implementerBrief?.enabled !== false;
  } catch {
    return true;
  }
}

export const briefOpen = (kind) => `=== ${kind.toUpperCase()} BRIEF (harness, for this run) ===`;
export const briefClose = (kind) => `=== END ${kind.toUpperCase()} BRIEF ===`;

/** A brief source file without its HTML comment header, LF line ends, trimmed. "" when missing. */
export function readBriefPart(root, rel, fsLike = nodeFs) {
  try {
    return fsLike
      .readFileSync(join(root, rel), "utf8")
      .replace(/\r\n/g, "\n")
      .replace(/<!--[\s\S]*?-->/g, "")
      .trim();
  } catch {
    return "";
  }
}

function engineOf(root) {
  try {
    const e = readConfig(root)?.engine;
    return typeof e === "string" && /^[a-z0-9-]+$/.test(e) ? e : "godot";
  } catch {
    return "godot";
  }
}

/**
 * The full brief text for `kind`, sentinels included; "" when the kind is unknown or its body file is
 * missing. An implementer brief on a Godot project ends with the Godot standards digest; on another
 * engine it points at that engine's coding standards instead.
 */
export function buildBrief(kind, { root = ".", fsLike = nodeFs } = {}) {
  if (!BRIEF_KINDS.includes(kind)) return "";
  const body = readBriefPart(root, BRIEF_FILES[kind], fsLike);
  if (!body) return "";
  const parts = [briefOpen(kind), body];
  if (kind === "implementer") {
    const engine = engineOf(root);
    const digest = engine === "godot" ? readBriefPart(root, GODOT_DIGEST, fsLike) : "";
    parts.push(
      digest ||
        `**Engine standards:** \`.playdreams/engines/${engine}/agent-extensions/coding-standards.md\` (read it before your first code write).`,
    );
  }
  parts.push(briefClose(kind));
  return parts.join("\n\n");
}
