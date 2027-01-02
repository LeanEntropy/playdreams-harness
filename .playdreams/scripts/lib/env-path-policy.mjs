// Where the publisher file may live. It never lives under the home directory (any platform) or
// under an OS or config directory (OD1). Every rule runs on the path as written and again on its
// realpath, so a symlink — on the file or on any parent directory — cannot route around a rule.
// Every `reason` names the file by ROLE, never by path (Keys plan G5): scripts print reasons to
// stderr, which the session reads. The checked path stays on the result (`path`) for code.
import nodeFs from "node:fs";
import { homedir } from "node:os";
import nodePath from "node:path";
import { normalizeDrivePath } from "./repo-root.mjs";

const TEMPLATE_NAME = /\.(example|sample|template|dist)$/i;
const UNEXPANDED = /^~|%[^%\s]+%|\$\{?[A-Za-z_]/;
const RECOMMENDED = "C:\\projects\\<studio>\\.env.publisher, /srv/<studio>/ or /opt/<studio>/";

export const defaultPathCtx = () => ({
  platform: process.platform,
  home: homedir(),
  osEnv: process.env,
});

// Case-insensitive lookup: Windows env names are case-insensitive, and an injected osEnv is a
// plain object.
function envGet(osEnv, name) {
  const k = Object.keys(osEnv ?? {}).find((x) => x.toUpperCase() === name);
  return k ? osEnv[k] : undefined;
}

export function forbiddenRoots({ platform, home, osEnv = {} }) {
  const roots = [home];
  if (platform === "win32")
    roots.push(
      envGet(osEnv, "APPDATA"),
      envGet(osEnv, "LOCALAPPDATA"),
      envGet(osEnv, "PROGRAMDATA"),
      envGet(osEnv, "SYSTEMROOT"),
      "C:\\Windows",
    );
  else roots.push("/etc", "/private/etc", "/Library", "/System", envGet(osEnv, "XDG_CONFIG_HOME"));
  return roots.filter(Boolean);
}

function norm(p, platform) {
  const s = (platform === "win32" ? normalizeDrivePath(p) : String(p)).replace(/\/+$/, "");
  return platform === "win32" || platform === "darwin" ? s.toLowerCase() : s;
}
const under = (p, root, platform) => {
  const c = norm(p, platform);
  const r = norm(root, platform);
  return c === r || c.startsWith(`${r}/`);
};

export function checkPublisherPath(raw, ctx = defaultPathCtx(), roots = forbiddenRoots(ctx)) {
  const s = String(raw ?? "").trim();
  if (UNEXPANDED.test(s))
    return {
      ok: false,
      reason:
        "PUBLISHER_ENV_FILE is not expanded here (~, %VAR% and $VAR stay literal) — write the absolute path",
    };
  const p = ctx.platform === "win32" ? normalizeDrivePath(s) : s;
  const absolute =
    ctx.platform === "win32" ? /^[A-Za-z]:\//.test(p) || p.startsWith("//") : p.startsWith("/");
  if (!absolute) return { ok: false, reason: "PUBLISHER_ENV_FILE is not an absolute path" };
  if (TEMPLATE_NAME.test(nodePath.posix.basename(p)))
    return {
      ok: false,
      reason: "PUBLISHER_ENV_FILE names a template, not the real publisher file",
    };
  const hit = roots.find((r) => under(p, r, ctx.platform));
  if (hit)
    return {
      ok: false,
      reason: `the publisher file may not live under the home directory or an OS/config directory; use ${RECOMMENDED}`,
    };
  return { ok: true, path: p };
}

const realOr = (fs, p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

/**
 * Where a NEW publisher file would land, decided before anything is created: the existing parent's
 * realpath plus the basename, checked against the roots and their canonical spellings. A parent
 * that cannot be resolved is refused (PUBLISHER_UNVERIFIABLE), never trusted as typed.
 * -> { ok: true, path } | { ok: false, code }.
 */
export function canonicalCreatePath(raw, ctx = defaultPathCtx()) {
  const fs = ctx.fs ?? nodeFs;
  const lexical = checkPublisherPath(raw, ctx);
  if (!lexical.ok) return { ok: false, code: "PUBLISHER_PATH_REJECTED" };
  const typed = nodePath.resolve(lexical.path);
  let parent;
  try {
    parent = fs.realpathSync.native(nodePath.dirname(typed));
  } catch {
    return { ok: false, code: "PUBLISHER_UNVERIFIABLE" };
  }
  const canonical = nodePath.join(parent, nodePath.basename(typed));
  const roots = forbiddenRoots(ctx).flatMap((r) => [r, realOr(fs, r)]);
  if (!checkPublisherPath(canonical, ctx, roots).ok)
    return { ok: false, code: "PUBLISHER_PATH_REJECTED" };
  return { ok: true, path: canonical };
}

export function checkPublisherTarget(raw, ctx = defaultPathCtx()) {
  const fs = ctx.fs ?? nodeFs;
  const lexical = checkPublisherPath(raw, ctx);
  if (!lexical.ok) return { ok: false, code: "PUBLISHER_PATH_REJECTED", reason: lexical.reason };
  let st;
  try {
    st = fs.statSync(lexical.path);
  } catch (e) {
    const missing = e?.code === "ENOENT" || e?.code === "ENOTDIR";
    return missing
      ? {
          ok: false,
          code: "PUBLISHER_MISSING",
          reason: "the publisher file (PUBLISHER_ENV_FILE) does not exist",
        }
      : {
          ok: false,
          code: "PUBLISHER_UNREADABLE",
          reason: `the publisher file cannot be read (${e?.code ?? "error"})`,
        };
  }
  const canonical = realOr(fs, lexical.path);
  // Re-check the canonical spelling against the roots AND their canonical spellings.
  const roots = forbiddenRoots(ctx).flatMap((r) => [r, realOr(fs, r)]);
  const again = checkPublisherPath(canonical, ctx, roots);
  if (!again.ok)
    return {
      ok: false,
      code: "PUBLISHER_PATH_REJECTED",
      reason: `the publisher file resolves (through a link) to a refused place: ${again.reason}`,
    };
  if (!st.isFile())
    return {
      ok: false,
      code: "PUBLISHER_UNREADABLE",
      reason: "PUBLISHER_ENV_FILE points at something that is not a regular file",
    };
  if (ctx.platform !== "win32" && (st.mode & 0o077) !== 0)
    return {
      ok: false,
      code: "PUBLISHER_PERMISSIONS",
      reason: "the publisher file is readable by group or others — run `chmod 600` on it",
    };
  return { ok: true, path: canonical };
}
