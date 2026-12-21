// The project-assets extension point: a project adds its own section to the Art Studio Gallery
// without patching studio code. `.playdreams/config.json` names one browser ES module
// (`artStudio.projectAssets` ONLY: projects used the older `spriteStudio.projectAssets` for a
// server-side Node provider, so reading it as a browser module would break their Gallery); the
// studio serves it behind the same token gate as the rest of its API and the Gallery mounts it
// (project-assets.js). A module that imports a Node builtin is refused with a reason the page shows.
//
//   GET project-assets            -> { ok, configured, module: <repo-relative path> | null, error? }
//   GET project-assets/module.js  -> the module's source, or 404 when none is usable
//
// The path is checked on every request (config edits need no restart) by art-gen-paths.mjs's
// safeRepoPath: repo-relative, inside the project lexically and through links, not a link itself.
// It must also be a .js/.mjs file outside .playdreams/ and .git/, so it can never name harness
// state (the studio store and its session token live under .playdreams/).
import { readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { safeRepoPath } from "./art-gen-paths.mjs";
import { API_PREFIX } from "./sprite-studio-api.mjs";
import { safeMessage, sendJson } from "./sprite-studio-api-http.mjs";
import { checkRequest, SECURITY_HEADERS } from "./sprite-studio-auth.mjs";

const ROUTE = `${API_PREFIX}project-assets`;
const MODULE_ROUTE = `${ROUTE}/module.js`;
const DENY = /^(\.playdreams|\.git)(\/|$)/i;
const EXT = /\.m?js$/i;
const SPECIFIERS = [
  /\b(?:from|import)\s*["']([^"'\n]+)["']/g,
  /\b(?:import|require)\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
];
const BUILTINS = new Set(builtinModules);

/** The first Node builtin the source imports (node:x, or a bare builtin name), else null. */
export function nodeBuiltinImport(source) {
  for (const re of SPECIFIERS) {
    for (const m of source.matchAll(re)) {
      const spec = m[1].trim();
      if (spec.startsWith("node:") || BUILTINS.has(spec)) return spec;
    }
  }
  return null;
}

function configuredPath(repoRoot) {
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(join(repoRoot, ".playdreams/config.json"), "utf8"));
  } catch {
    return null;
  }
  const v = cfg?.artStudio?.projectAssets;
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** { configured: false } | { configured: true, rel, abs } | { configured: true, error }. */
export function projectAssetsModule(repoRoot) {
  const p = configuredPath(repoRoot);
  if (p === null) return { configured: false };
  try {
    const rel = safeRepoPath(repoRoot, p, "projectAssets");
    if (DENY.test(rel))
      return { configured: true, error: "projectAssets may not name harness state or .git" };
    if (!EXT.test(rel))
      return { configured: true, error: "projectAssets must name a .js or .mjs module" };
    const abs = join(repoRoot, rel);
    if (!statSync(abs, { throwIfNoEntry: false })?.isFile())
      return { configured: true, error: "projectAssets names no file" };
    const builtin = nodeBuiltinImport(readFileSync(abs, "utf8"));
    if (builtin !== null) {
      const name = builtin.replace(/[^\w:/.-]/g, "");
      const error = `projectAssets module imports the Node builtin "${name}"; it runs in the browser, so a server-side provider is not supported (bundle a browser-only module)`;
      process.stderr.write(`[art-studio] project assets refused: ${error}\n`);
      return { configured: true, error };
    }
    return { configured: true, rel, abs };
  } catch {
    return {
      configured: true,
      error: "projectAssets must be a repo-relative path inside the project",
    };
  }
}

/** Answer the two project-assets routes; false (nothing written) for any other target. */
export async function handleProjectAssetsApi(req, res, ss) {
  const raw = (typeof req?.url === "string" ? req.url : "").split("#")[0].split("?")[0];
  if (raw !== ROUTE && raw !== MODULE_ROUTE) return false;
  const gate = checkRequest(req, { port: ss?.port, token: ss?.token });
  if (!gate.ok) {
    sendJson(res, gate.status, {
      ok: false,
      code: gate.code,
      error: safeMessage(gate.code, gate.error, ss),
    });
    return true;
  }
  const method = typeof req.method === "string" ? req.method.toUpperCase() : "";
  if (method !== "GET" && method !== "HEAD") {
    sendJson(res, 405, { ok: false, code: "METHOD", error: "method not allowed" });
    return true;
  }
  const mod = projectAssetsModule(ss.repoRoot);
  if (raw === ROUTE) {
    // Fixed strings only: no path, configured or resolved, goes back on the wire.
    const error = mod.error ? { error: mod.error } : {};
    sendJson(res, 200, { ok: true, configured: mod.configured, module: mod.rel ?? null, ...error });
    return true;
  }
  const body = mod.abs
    ? (() => {
        try {
          return readFileSync(mod.abs);
        } catch {
          return null;
        }
      })()
    : null;
  if (body === null) {
    sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: "no project assets module" });
    return true;
  }
  res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", ...SECURITY_HEADERS });
  res.end(method === "HEAD" ? undefined : body);
  return true;
}
