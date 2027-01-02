// The declared publisher file, for block-secret-reads: a publisher file need not be named `.env*`
// (`PUBLISHER_ENV_FILE=/srv/studio/publisher.cfg`), so its NAME proves nothing. The paths come from
// the RESOLVER's own discovery (env-layers.mjs declaredPublisherFiles: the project's pair and, in a
// worktree, the main checkout's pair), so guard and resolver cannot drift. Read-only, in-process,
// no spawn. Should that read throw, every active `PUBLISHER_ENV_FILE=` line of the cwd's own pair
// counts instead. Returns matchers over normalised paths only.
import nodeFs from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { declaredPublisherFiles } from "../../scripts/lib/env-layers.mjs";

const LINE = /^\s*PUBLISHER_ENV_FILE\s*=\s*(.*)$/;

// The fallback: every path named by a PUBLISHER_ENV_FILE line in the cwd's own pair.
function linesOf(cwd, fs) {
  const out = [];
  for (const name of [".env", ".env.local"]) {
    let text;
    try {
      text = fs.readFileSync(resolve(cwd, name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = LINE.exec(line);
      if (!m) continue;
      const v = m[1].trim().replace(/^["']|["']$/g, "");
      if (v) out.push(v);
    }
  }
  return out;
}

/** Every declared publisher path for a project rooted at `cwd` (paths only). */
export function declaredPublisherPaths(cwd, fs = nodeFs, mainRoot) {
  try {
    const opts = { root: cwd, fs, ...(mainRoot !== undefined ? { mainRoot } : {}) };
    return [...new Set([...declaredPublisherFiles(opts), ...linesOf(cwd, fs)])];
  } catch {
    return linesOf(cwd, fs);
  }
}

/**
 * publisherGuard(cwd, { fs, platform, mainRoot }) -> { names, matches(path), mentions(text) }. `matches`
 * takes a path as pathIs hands it (spelled or canonical, forward slashes); `mentions` is true when
 * text names a declared file's basename (the inline and fail-closed layers). `mainRoot` is a test
 * seam for the main checkout (default: the resolver finds it from the git common dir).
 */
export function publisherGuard(cwd, { fs = nodeFs, platform = process.platform, mainRoot } = {}) {
  const fold = platform === "win32" || platform === "darwin";
  const norm = (p) => {
    const s = (isAbsolute(p) ? p : resolve(cwd, p)).replaceAll("\\", "/").replace(/\/+$/, "");
    return fold ? s.toLowerCase() : s;
  };
  const paths = new Set();
  const names = new Set();
  for (const raw of declaredPublisherPaths(cwd, fs, mainRoot)) {
    paths.add(norm(raw));
    names.add(basename(raw.replaceAll("\\", "/")).toLowerCase());
    try {
      paths.add(norm(fs.realpathSync.native(resolve(cwd, raw))));
    } catch {}
  }
  return {
    names: [...names],
    matches: (p) => paths.size > 0 && Boolean(p) && paths.has(norm(String(p))),
    mentions: (text) => {
      const s = String(text ?? "").toLowerCase();
      for (const n of names) if (n && s.includes(n)) return true;
      return false;
    },
  };
}
