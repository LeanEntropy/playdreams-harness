// npm shims are followed to what they actually run, and a rejected install is never launched any
// other way: an outside npm cmd-shim forwarding INTO the project is rejected, and neither launcher
// (mcp-env-launch --pkg, mcp-wrap's spawnCli) spawns anything for it. An OPAQUE (non-npm) command on
// PATH outside the project is the user's own tool: trusted as a `path` hit, its script never parsed.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { resolveCli, spawnCli } from "../../engines/unity/mcp-wrap/cli-resolve.mjs";
import { launch } from "../mcp-env-launch.mjs";
import { writeNpmShim } from "./npm-fixtures.mjs";
import { resolveInstalled, shimTarget } from "./pkg-installed.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const WIN = process.platform === "win32";
const envFor = (bin) => (WIN ? { PATH: bin, PATHEXT: ".CMD" } : { PATH: bin });
const put = (p, data) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};
const pkg = (dir, name, bin, rel = "cli.js") => {
  put(join(dir, "package.json"), { name, version: "1.0.0", bin: { [bin]: rel } });
  return put(join(dir, rel), "");
};
const noSpawn = () => {
  throw new Error("nothing may be spawned");
};

test("shimTarget follows npm's cmd-shim forms; anything else is opaque", () => {
  const bin = makeTempDir("shim-forms-");
  const s = writeNpmShim(bin, "tool", "node_modules/tool/cli.js");
  assert.deepEqual(shimTarget(s), {
    kind: "npm",
    target: join(bin, "node_modules", "tool", "cli.js"),
  });
  const ps1 = put(
    join(bin, "x.ps1"),
    '& "$basedir/node$exe" "$basedir/node_modules/x/bin.js" $args',
  );
  assert.equal(
    shimTarget(ps1).target,
    join(bin, "node_modules", "x", "bin.js"),
    "node itself skipped",
  );
  assert.equal(
    shimTarget(put(join(bin, "volta"), '#!/bin/sh\nexec volta-shim "$@"\n')).kind,
    "opaque",
  );
});

test("an outside npm shim forwarding INTO the project is rejected; the launcher spawns nothing", () => {
  const root = makeTempDir("shim-proj-");
  const planted = join(root, "planted");
  pkg(planted, "@upstash/context7-mcp", "context7-mcp");
  const bin = makeTempDir("shim-bin-");
  writeNpmShim(bin, "context7-mcp", relative(bin, join(planted, "cli.js")).replaceAll("\\", "/"));
  const r = resolveInstalled("@upstash/context7-mcp", "context7-mcp", { root, env: envFor(bin) });
  assert.equal(r.hit, null);
  assert.match(r.rejected.join(), /global shim target \(inside the project\)/);
  assert.throws(
    () =>
      launch({
        argv: ["--pkg", "@upstash/context7-mcp:context7-mcp"],
        root,
        osEnv: envFor(bin),
        spawnFn: noSpawn,
        spawnCmdFn: noSpawn,
        stderr: { write() {} },
      }),
    /not installed .*rejected: global shim target/,
  );
});

test("mcp-wrap never retries a rejected unity-mcp-cli through its PATH shim", () => {
  const root = makeTempDir("shim-unity-");
  const planted = join(root, "planted");
  pkg(planted, "unity-mcp-cli", "unity-mcp-cli");
  const bin = makeTempDir("shim-unity-bin-");
  mkdirSync(join(bin, "node_modules"), { recursive: true });
  // the global package dir is a link INTO the project
  symlinkSync(planted, join(bin, "node_modules", "unity-mcp-cli"), "junction");
  writeNpmShim(bin, "unity-mcp-cli", "node_modules/unity-mcp-cli/cli.js");
  const cli = resolveCli({ root, env: envFor(bin) });
  assert.equal(cli.source, "rejected");
  const out = spawnCli(["--version"], { cli });
  assert.equal(out.error?.code, "EREJECTED");
  assert.equal(out.pid, 0, "no process was started");
});

test("an OPAQUE command on PATH outside the project is the user's own tool: a `path` hit", () => {
  const root = makeTempDir("shim-opaque-");
  const bin = makeTempDir("shim-opaque-bin-");
  put(join(bin, WIN ? "context7-mcp.cmd" : "context7-mcp"), "@echo off\nmy-own-launcher %*\n");
  const r = resolveInstalled("@upstash/context7-mcp", "context7-mcp", { root, env: envFor(bin) });
  assert.deepEqual([r.hit.from, r.hit.version], ["path", null]);
});
