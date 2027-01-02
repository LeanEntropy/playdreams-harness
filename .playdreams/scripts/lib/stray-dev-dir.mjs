// A stray harness development directory inside an INSTALL. An early installer (2026-07) copied
// three files of it into game projects; the old source-repo probe then read every such install as
// the harness repo and disabled its central telemetry for good. The updater removes the directory
// when it holds exactly what that installer copied, and only warns when it holds anything else —
// it may be the user's own work. Never touches the harness source repo itself.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { inHarnessRepo } from "../paths.mjs";

export const STRAY_DEV_DIR = "harness-dev"; // no trailing slash: never a navigable pointer
// The complete set the early installer copied (observed in all three affected installs).
export const INSTALL_COPIED = Object.freeze(["README.md", "_harness-dev.md", "wire-unity-mcp.mjs"]);

function listFiles(dir, fsLike, base = dir) {
  const out = [];
  for (const e of fsLike.readdirSync(dir, { withFileTypes: true })) {
    const p = nodePath.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, fsLike, base));
    else out.push(nodePath.relative(base, p).replaceAll("\\", "/"));
  }
  return out.sort();
}

/** `{ state: none|source|known|unknown, files, foreign }` — what the updater would do and why. */
export function inspectStrayDevDir(root = ".", { fsLike = nodeFs } = {}) {
  const dir = nodePath.join(root, STRAY_DEV_DIR);
  if (!fsLike.existsSync(dir)) return { state: "none", files: [], foreign: [] };
  if (inHarnessRepo(root)) return { state: "source", files: [], foreign: [] };
  const files = listFiles(dir, fsLike);
  const foreign = files.filter((f) => !INSTALL_COPIED.includes(f));
  return { state: foreign.length ? "unknown" : "known", files, foreign };
}

/** Remove a known stray copy; report an unknown one. Returns `{ action, files, foreign }`. */
export function cleanStrayDevDir(root = ".", { fsLike = nodeFs, dryRun = false } = {}) {
  const r = inspectStrayDevDir(root, { fsLike });
  if (r.state === "known") {
    if (!dryRun)
      fsLike.rmSync(nodePath.join(root, STRAY_DEV_DIR), { recursive: true, force: true });
    return { action: dryRun ? "would-remove" : "removed", files: r.files, foreign: [] };
  }
  if (r.state === "unknown") return { action: "warn", files: r.files, foreign: r.foreign };
  return { action: "none", files: [], foreign: [] };
}

/** The one updater log line for a cleanup result, or null when there is nothing to say. */
export function strayDevDirLine(res) {
  if (res.action === "removed" || res.action === "would-remove")
    return `[update] ${res.action === "removed" ? "removed" : "would remove"} a stray ${STRAY_DEV_DIR} directory (${res.files.length} file(s) an early installer copied in; it blocked this project's telemetry upload).`;
  if (res.action === "warn")
    return `[update] WARNING: this project has a ${STRAY_DEV_DIR} directory with files the harness never installed (${res.foreign.slice(0, 5).join(", ")}${res.foreign.length > 5 ? " …" : ""}). Left in place — the harness does not read it; delete it if it is not yours.`;
  return null;
}
