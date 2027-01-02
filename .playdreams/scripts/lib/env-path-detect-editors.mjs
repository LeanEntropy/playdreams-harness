// The Godot and Unity Hub finders for Keys page path autofill (lib/env-path-detect.mjs), plus the
// shared context they and the other finders run in: file checks over an injected { platform, env,
// fs, home }, nothing run, fetched or written. Split out so each module stays under the line cap.
import nodeFs from "node:fs";
import { homedir } from "node:os";
import nodePath from "node:path";
import { parseGodotVersion } from "../engine-version.mjs";
import { resolvePosixCommand, resolveWinCommand } from "./win-cmd.mjs";

const norm = (p) => String(p).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
const numParts = (v) =>
  String(v ?? "")
    .match(/\d+/g)
    ?.map(Number) ?? [];
export function newer(a, b) {
  const x = numParts(a);
  const y = numParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? -1) !== (y[i] ?? -1)) return (y[i] ?? -1) - (x[i] ?? -1);
  return 0;
}

export function context({
  platform = process.platform,
  env = process.env,
  fs: rawFs = nodeFs,
  home,
} = {}) {
  const P = platform === "win32" ? nodePath.win32 : nodePath.posix;
  // Never touch a UNC path (\\host\share or //host/share): an SMB lookup of a spoofable host can
  // leak the user's NTLM hash. Every fs call detection makes goes through this guard.
  const unc = (p) => /^[\\/]{2}/.test(String(p));
  const refuse = () => {
    throw Object.assign(new Error("UNC path skipped"), { code: "ENOENT" });
  };
  const fs = {
    existsSync: (p) => !unc(p) && rawFs.existsSync(p),
    statSync: (p, ...r) => (unc(p) ? refuse() : rawFs.statSync(p, ...r)),
    readdirSync: (p, ...r) => (unc(p) ? refuse() : rawFs.readdirSync(p, ...r)),
    readFileSync: (p, ...r) => (unc(p) ? refuse() : rawFs.readFileSync(p, ...r)),
  };
  const exists = (p) => {
    try {
      return Boolean(p) && fs.existsSync(p);
    } catch {
      return false;
    }
  };
  // An editor is a FILE: a directory that merely carries an editor's name is not one.
  const isFile = (p) => {
    try {
      return Boolean(p) && fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const list = (d) => {
    try {
      return exists(d) ? fs.readdirSync(d).map(String) : [];
    } catch {
      return [];
    }
  };
  // A candidate path in this platform's spelling (host-native helpers may join with "/").
  const spell = (p) => (platform === "win32" ? String(p).replaceAll("/", "\\") : String(p));
  const onPath = (cmd) =>
    platform === "win32"
      ? resolveWinCommand(cmd, { env, fs, skipCwd: true, noUnc: true })
      : resolvePosixCommand(cmd, { env, fs, skipCwd: true });
  return { platform, env, fs, P, exists, isFile, list, spell, onPath, home: home ?? homedir() };
}

// Keep the first of each path (case-insensitive, slash-insensitive), only those that exist.
export function existing(c, found) {
  const seen = new Set();
  const out = [];
  for (const f of found) {
    const k = norm(f.path);
    if (!f.path || seen.has(k) || !c.exists(f.path)) continue;
    seen.add(k);
    out.push({ ...f, path: c.spell(f.path) });
  }
  return out;
}

const GODOT_FILE = (win) => (name) =>
  win
    ? /^godot[^\\/]*\.exe$/i.test(name) && !/console/i.test(name)
    : /^godot/i.test(name) && !/console/i.test(name);

/** Godot editors on this machine, all three systems; ranked: the pinned version, then newest. */
export function godotCandidates(o = {}, pin = null) {
  const c = context(o);
  const { P, env, list, home } = c;
  const win = c.platform === "win32";
  const isGodot = GODOT_FILE(win);
  const found = [];
  const add = (path, source) => found.push({ path, source });
  const inDir = (dir, source) => {
    for (const n of list(dir).filter(isGodot)) add(P.join(dir, n), source);
  };
  for (const cmd of ["godot", "godot4"]) {
    const hit = c.onPath(cmd);
    if (hit) add(hit, "found in PATH");
  }
  const sep = win ? ";" : ":";
  for (const d of String(env.PATH ?? "").split(sep))
    if (P.isAbsolute(d.trim())) inDir(d.trim(), "found in PATH");
  if (win) {
    const la = env.LOCALAPPDATA ?? P.join(home, "AppData", "Local");
    const pf = env.ProgramFiles ?? "C:\\Program Files";
    const pf86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    inDir(P.join(la, "Microsoft", "WinGet", "Links"), "winget");
    const pkgs = P.join(la, "Microsoft", "WinGet", "Packages");
    for (const d of list(pkgs).filter((n) => /^GodotEngine\.GodotEngine/i.test(n)))
      inDir(P.join(pkgs, d), "winget");
    const scoop = P.join(env.USERPROFILE ?? home, "scoop", "apps");
    for (const d of list(scoop).filter((n) => /^godot/i.test(n)))
      inDir(P.join(scoop, d, "current"), "Scoop");
    for (const base of [pf86, pf])
      inDir(P.join(base, "Steam", "steamapps", "common", "Godot Engine"), "Steam");
    for (const d of list(pf).filter((n) => /^godot/i.test(n)))
      inDir(P.join(pf, d), "Program Files");
    const progs = P.join(la, "Programs");
    for (const d of list(progs).filter((n) => /^godot/i.test(n)))
      inDir(P.join(progs, d), "installed program");
  } else if (c.platform === "darwin") {
    for (const [apps, source] of [
      ["/Applications", "/Applications"],
      [P.join(home, "Applications"), "~/Applications"],
    ])
      for (const a of list(apps).filter((n) => /^godot.*\.app$/i.test(n)))
        add(P.join(apps, a, "Contents", "MacOS", "Godot"), source);
    add("/opt/homebrew/bin/godot", "Homebrew");
    const steam = P.join(
      home,
      "Library",
      "Application Support",
      "Steam",
      "steamapps",
      "common",
      "Godot Engine",
    );
    add(P.join(steam, "Godot.app", "Contents", "MacOS", "Godot"), "Steam");
  } else {
    inDir("/usr/bin", "system install");
    inDir("/usr/local/bin", "system install");
    inDir(P.join(home, ".local", "bin"), "~/.local/bin");
    add("/var/lib/flatpak/exports/bin/org.godotengine.Godot", "Flatpak");
    add(
      P.join(home, ".local", "share", "flatpak", "exports", "bin", "org.godotengine.Godot"),
      "Flatpak",
    );
    inDir("/snap/bin", "snap");
    inDir(P.join(home, ".local", "share", "Steam", "steamapps", "common", "Godot Engine"), "Steam");
  }
  const rows = existing(c, found).map((f) => {
    const v = parseGodotVersion(f.path);
    return { ...f, ...(v ? { version: v.full, majorMinor: v.majorMinor } : {}), ok: true };
  });
  const rank = (r) => (pin && r.majorMinor === pin ? 0 : r.version ? 1 : 2);
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || newer(a.r.version, b.r.version) || a.i - b.i)
    .map(({ r: { majorMinor: _m, ...r } }) => r);
}

/** Unity editors from Unity Hub's default and custom folders; the project's version first. */
export function unityCandidates(o = {}, projectVersion = null) {
  const c = context(o);
  const { P, env, list, home } = c;
  const win = c.platform === "win32";
  const mac = c.platform === "darwin";
  const editorIn = (base, ver) =>
    mac
      ? P.join(base, ver, "Unity.app", "Contents", "MacOS", "Unity")
      : P.join(base, ver, "Editor", win ? "Unity.exe" : "Unity");
  const hubDefault = win
    ? P.join(env.ProgramFiles ?? "C:\\Program Files", "Unity", "Hub", "Editor")
    : mac
      ? "/Applications/Unity/Hub/Editor"
      : P.join(home, "Unity", "Hub", "Editor");
  const hubConfig = win
    ? P.join(env.APPDATA ?? P.join(home, "AppData", "Roaming"), "UnityHub")
    : mac
      ? P.join(home, "Library", "Application Support", "UnityHub")
      : P.join(home, ".config", "UnityHub");
  let custom = null;
  try {
    const v = JSON.parse(
      String(c.fs.readFileSync(P.join(hubConfig, "secondaryInstallPath.json"), "utf8")),
    );
    if (typeof v === "string" && v.trim()) custom = v.trim();
  } catch {}
  const found = [];
  for (const [base, source] of [
    [hubDefault, "Unity Hub default"],
    [custom, "Unity Hub custom folder"],
  ])
    if (base)
      for (const ver of list(base)) found.push({ path: editorIn(base, ver), source, version: ver });
  // Only a real editor FILE under a Hub version folder (the folder name is Hub's own record of the
  // version it installed there); a directory named Unity.exe is no editor.
  return existing(c, found)
    .filter((f) => c.isFile(f.path))
    .map((f, i) => ({
      ...f,
      ok: true,
      ...(projectVersion && f.version === projectVersion ? { matches: true } : {}),
      i,
    }))
    .sort(
      (a, b) =>
        Number(Boolean(b.matches)) - Number(Boolean(a.matches)) ||
        newer(a.version, b.version) ||
        a.i - b.i,
    )
    .map(({ i: _i, ...r }) => r);
}
