// Shared fixtures for the transcript-search tests: a synthetic ~/.claude/projects store, the
// transcript entry builders, and the git-free index build.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { buildIndex, resolveRows } from "./transcript-index.mjs";

export const dirNameFor = (p) => [...p].map((c) => (/[a-zA-Z0-9]/.test(c) ? c : "-")).join("");

export const noGit = () => {
  throw new Error("git unavailable");
};

export const entry = (cwd, sessionId, text, role = "user", extra = {}) => ({
  type: role,
  cwd,
  sessionId,
  timestamp: extra.timestamp ?? "2026-08-01T10:00:00.000Z",
  message: { role, content: [{ type: "text", text }] },
  ...extra,
});

export const jsonl = (entries) => `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;

/** A fake `~/.claude/projects` plus a helper that files a transcript under a cwd's sanitized name. */
export function makeStore(prefix) {
  const home = makeTempDir(prefix);
  const store = join(home, ".claude", "projects");
  mkdirSync(store, { recursive: true });
  const write = (cwd, name, entries) => {
    const dir = join(store, dirNameFor(cwd));
    mkdirSync(dir, { recursive: true });
    const p = join(dir, `${name}.jsonl`);
    writeFileSync(p, jsonl(entries));
    return p;
  };
  return { home, store, write };
}

export const build = (root, store, opts = {}) =>
  buildIndex({ root, storeDir: store, gitFn: noGit, ...opts });

/** The rows file the manifest COMMITTED to — never a name guessed from the directory. */
export const rowsText = (root) => readFileSync(resolveRows(root), "utf8");
