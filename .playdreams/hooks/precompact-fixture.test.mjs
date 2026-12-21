// Shared fixtures for the precompact learning-baseline tests (precompact-baseline*.test.mjs).
// TEST SUPPORT ONLY — nothing here is wired as a hook.
//
// One transcript builder, one fake HOME, one runner. The baseline runs the EXTRACTIVE path in
// every arm — `withoutApiKey` clears ANTHROPIC_API_KEY — so no test reaches the network, and
// every transcript is a synthetic file under a run-scoped temp dir.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { datedMemory, SESSION_NOTES } from "../scripts/paths.mjs";
import { main } from "./precompact-save.mjs";

export const TODAY = new Date().toISOString().slice(0, 10);

export function withoutApiKey(fn) {
  const saved = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "";
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  }
}

export const userEntry = (text, extra = {}) => ({
  type: "user",
  message: { role: "user", content: [{ type: "text", text }] },
  ...extra,
});

export const assistantEntry = (blocks, extra = {}) => ({
  type: "assistant",
  message: { role: "assistant", content: blocks },
  ...extra,
});

export const jsonl = (entries) => `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;

/** Claude Code's own dir-name rule, written independently of the module under test. */
export const dirNameFor = (p) => [...p].map((c) => (/[a-zA-Z0-9]/.test(c) ? c : "-")).join("");

/** A root plus a fake `~/.claude/projects/<sanitized root>/` to drop transcripts into. */
export function makeSession(prefix) {
  const root = makeTempDir(prefix);
  const fakeHome = makeTempDir(`${prefix}home-`);
  const projectDir = join(fakeHome, ".claude", "projects", dirNameFor(root));
  mkdirSync(projectDir, { recursive: true });
  return { root, fakeHome, projectDir };
}

export async function runWithHome(fakeHome, args) {
  const savedHome = process.env.HOME;
  const savedProfile = process.env.USERPROFILE;
  process.env.HOME = fakeHome;
  process.env.USERPROFILE = fakeHome;
  try {
    await withoutApiKey(() => main(args));
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedProfile;
  }
}

export const outputs = (root) => ({
  dated: readFileSync(join(root, datedMemory(TODAY)), "utf8"),
  notes: readFileSync(join(root, SESSION_NOTES), "utf8"),
});
