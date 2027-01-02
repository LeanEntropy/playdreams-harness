// Shared fixtures for the knowledge-staleness tests: the frozen clock, a log wide enough to
// satisfy the coverage gate, an inventory entry, the "coverage already decided" context, and one
// temp tree exercising every reference-source class.
import { mkdirSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { DAY_MS, MIN_SESSIONS_OBSERVED, MIN_WINDOW_DAYS } from "./knowledge-staleness.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

export const NOW = Date.parse("2026-09-03T00:00:00Z");
export const ago = (d) => new Date(NOW - d * DAY_MS).toISOString();

/** `sessions` sessions of reads spanning `spanDays` and ending `endedDaysAgo` before NOW. */
export function wideEvents({
  sessions = MIN_SESSIONS_OBSERVED,
  spanDays = MIN_WINDOW_DAYS + 1,
  endedDaysAgo = 0,
} = {}) {
  const out = [];
  for (let i = 0; i < sessions; i++)
    out.push({
      kind: "knowledge",
      event: "read",
      ok: true,
      path: "docs/GDD.md",
      docKind: "doc",
      session: `s${i}`,
      ts: ago(i === 0 ? endedDaysAgo + spanDays : endedDaysAgo),
    });
  return out;
}

export const inv = (rel, kind = "extension") => ({ rel, kind });

/** A context where the coverage gate has already passed, so classification is what is under test. */
export const decided = { sufficient: true, now: NOW, windowDays: 400 };

// One temp tree exercising EVERY reference-source class at once.
export function refTree() {
  const root = makeTempDir("knowledge-staleness-");
  const w = (rel, text) => {
    const abs = nodePath.join(root, rel);
    mkdirSync(nodePath.dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  };
  w(".playdreams/agent-extensions/_by-hook.md", "x");
  w(".playdreams/agent-extensions/_by-cli.md", "x");
  w(".playdreams/agent-extensions/_by-command.md", "x");
  w(".playdreams/agent-extensions/_by-persona.md", "x");
  w(".playdreams/agent-extensions/_by-skill.md", "x");
  w(".playdreams/agent-extensions/_by-doctrine.md", "x");
  w(".playdreams/agent-extensions/_by-nobody.md", "x");
  w(".playdreams/hooks/a-gate.mjs", "// see _by-hook.md before blocking\n");
  w(".playdreams/scripts/a-cli.mjs", "// docs: .playdreams/agent-extensions/_by-cli.md\n");
  w(".playdreams/commands/go.md", "read `_by-command.md` first\n");
  w(".playdreams/personas/civi/agent.md", "Read _by-persona.md on any design pass.\n");
  w(".playdreams/skills/thing/SKILL.md", "---\nname: thing\n---\nsee _by-skill.md\n");
  w(".playdreams/harness-doctrine.md", "- `_by-doctrine.md` — the thing\n");
  return root;
}
