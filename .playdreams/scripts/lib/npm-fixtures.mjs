// npm-fixtures — test support for code that drives real npm: tiny fixture packages packed with ONE
// real `npm pack`, and an npm runner pinned OFFLINE (unreachable registry + `offline`, its own
// cache), so a test installs only from local `file:` tarballs and never touches the network.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { runNpm } from "./mcp-external.mjs";

/** The environment every fixture npm call runs under: offline, isolated cache, no audit/fund. */
export function offlineNpmEnv(cacheDir, base = process.env) {
  return {
    ...base,
    npm_config_registry: "http://127.0.0.1:9/",
    npm_config_offline: "true",
    npm_config_cache: cacheDir,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    npm_config_fetch_retries: "0",
  };
}

/** An npm runner bound to the offline env that counts its calls in `runner.calls`. */
export function offlineRunner(cacheDir) {
  const env = offlineNpmEnv(cacheDir);
  const runner = (args, opts = {}) => {
    runner.calls.push({ args, cwd: opts.cwd });
    return runNpm(args, { ...opts, env });
  };
  runner.calls = [];
  return runner;
}

/**
 * Write each { name, version, bin, source?, scripts?, dependencies? } as a package whose every bin prints "<name> <version>"
 * (or runs `source`, a whole cli.js), then pack them all with one `npm pack` into `<dir>/pkgs`.
 * Returns { "<name>@<version>": absTgz }.
 */
export function packFixtures(dir, specs, { cacheDir = nodePath.join(dir, "npm-cache") } = {}) {
  const srcRoot = nodePath.join(dir, "pkg-src");
  const dest = nodePath.join(dir, "pkgs");
  nodeFs.mkdirSync(dest, { recursive: true });
  const dirs = [];
  for (const { name, version, bin, source, scripts, dependencies } of specs) {
    const d = nodePath.join(srcRoot, `${name.replace(/[@/]/g, "_")}-${version}`);
    nodeFs.mkdirSync(d, { recursive: true });
    const bins = Object.fromEntries((bin ?? [name.split("/").pop()]).map((b) => [b, "cli.js"]));
    const pj = { name, version, bin: bins, ...(scripts ? { scripts } : {}) };
    if (dependencies) pj.dependencies = dependencies;
    nodeFs.writeFileSync(nodePath.join(d, "package.json"), `${JSON.stringify(pj, null, 2)}\n`);
    nodeFs.writeFileSync(
      nodePath.join(d, "cli.js"),
      source ?? `#!/usr/bin/env node\nconsole.log(${JSON.stringify(`${name} ${version}`)});\n`,
    );
    dirs.push(d);
  }
  const r = runNpm(["pack", ...dirs, "--pack-destination", dest], {
    cwd: dir,
    env: offlineNpmEnv(cacheDir),
  });
  if (!r.ok) throw new Error(`npm pack failed: ${r.output}`);
  const out = {};
  for (const { name, version } of specs)
    out[`${name}@${version}`] = nodePath.join(
      dest,
      `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`,
    );
  return out;
}

/**
 * A global-install shim in npm's own cmd-shim format: `<binDir>/<name>.cmd` running
 * "%dp0%\<rel>" on Windows, the sh shim running "$basedir/<rel>" elsewhere. `rel` is relative to
 * `binDir` (forward slashes). Returns the shim path.
 */
export function writeNpmShim(binDir, name, rel) {
  nodeFs.mkdirSync(binDir, { recursive: true });
  const win = process.platform === "win32";
  const p = nodePath.join(binDir, win ? `${name}.cmd` : name);
  const body = win
    ? `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\n"%_prog%" "%dp0%\\${rel.replaceAll("/", "\\")}" %*\r\n`
    : `#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/${rel}" "$@"\n`;
  nodeFs.writeFileSync(p, body, { mode: 0o755 });
  return p;
}

/** A `file:` spec for `tgz`, relative to `fromDir` (forward slashes, as npm writes it). */
export const fileSpec = (tgz, fromDir) =>
  `file:${nodePath.relative(fromDir, tgz).replaceAll("\\", "/")}`;

/** The `sha512-…` SRI integrity of a packed tarball: what the registry's dist.integrity would be. */
export const tarballIntegrity = (tgz) =>
  `sha512-${createHash("sha512").update(nodeFs.readFileSync(tgz)).digest("base64")}`;
