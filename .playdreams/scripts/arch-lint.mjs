import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { stripGdComments } from "./lib/gdscript-comments.mjs";

// Cheap static pre-smoke lint. Catches problems that guarantee a boot failure
// (an unresolved preload/load resource path) before the expensive runtime smoke
// pays to boot the engine. Pure verdict fn (regex + injectable fs) so it
// unit-tests without touching disk. Route at the `file-audit` (haiku) tier.

const PRELOAD_RE = /\b(?:preload|load)\s*\(\s*["'](res:\/\/[^"']+)["']\s*\)/g;

export function lintVerdict(files, opts = {}) {
  const projectDir = opts.projectDir ?? ".";
  const maxLines = opts.maxLines ?? 300;
  const exists = opts.existsFn ?? existsSync;
  const violations = [];
  for (const f of files) {
    const lines = stripGdComments(f.content).split(/\r?\n/);
    lines.forEach((code, idx) => {
      PRELOAD_RE.lastIndex = 0;
      for (const m of code.matchAll(PRELOAD_RE)) {
        const rel = m[1].replace(/^res:\/\//, "");
        if (!exists(path.join(projectDir, rel))) {
          violations.push({
            path: f.path,
            line: idx + 1,
            rule: "preload-path",
            message: `unresolved resource: ${m[1]}`,
          });
        }
      }
    });
    // Advisory only — over-long files are a maintainability smell, not a boot blocker.
    if (/\.(gd|cs)$/.test(f.path) && lines.length > maxLines) {
      violations.push({
        path: f.path,
        line: lines.length,
        rule: "file-size",
        message: `${lines.length} lines > ${maxLines}`,
      });
    }
  }
  const blocking = violations.filter((v) => v.rule === "preload-path");
  return {
    ok: blocking.length === 0,
    violations,
    reason: blocking.length ? `${blocking.length} unresolved resource path(s)` : "ok",
  };
}

// CLI: node arch-lint.mjs <file.gd> [<file.gd> ...] — prints JSON, exit 1 if not ok.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2).map((p) => ({ path: p, content: readFileSync(p, "utf8") }));
  // res:// preload paths resolve against the game project (config.gameDir, default cwd).
  const v = lintVerdict(files, { projectDir: resolveGameRoot(process.cwd()) });
  console.log(JSON.stringify(v, null, 2));
  process.exit(v.ok ? 0 : 1);
}
