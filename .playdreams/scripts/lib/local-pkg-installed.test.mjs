// resolveInstalled: the one resolver for an EXISTING install — the active mcp-external tree, the old
// mcp-servers copy, a global npm install, a bare PATH command — with every hop canonicalised and
// contained (lib/local-pkg.mjs). A rejected hop falls through with a `rejected: <hop>` note.
import assert from "node:assert/strict";
import nodeFs, { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { insideRoot, realHop, resolve, resolveInstalled } from "./local-pkg.mjs";
import { writeNpmShim } from "./npm-fixtures.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const WIN = process.platform === "win32";
const PKG = "@upstash/context7-mcp";
const BIN = "context7-mcp";
const real = (p) => realpathSync.native(p);
const put = (p, data = "") => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};
const manifest = (dir, version, bin = "dist/index.js") =>
  put(join(dir, "package.json"), { name: PKG, version, bin: { [BIN]: bin } });
/** A package dir with its entry file. */
function pkgAt(dir, version, bin = "dist/index.js") {
  manifest(dir, version, bin);
  return put(join(dir, "dist", "index.js"));
}
const local = (root, tree, version) =>
  pkgAt(join(root, tree, "node_modules", ...PKG.split("/")), version);
/** A global install: an npm cmd-shim <bin>/<name>[.cmd] running <bin>/node_modules/<pkg>/dist/index.js. */
function globalSibling(version, { pkgDir } = {}) {
  const bin = makeTempDir("glob-bin-");
  writeNpmShim(bin, BIN, `node_modules/${PKG}/dist/index.js`);
  const dir = join(bin, "node_modules", ...PKG.split("/"));
  if (pkgDir) {
    mkdirSync(dirname(dir), { recursive: true });
    symlinkSync(pkgDir, dir, "junction");
  } else pkgAt(dir, version);
  return { bin, dir, entry: join(dir, "dist", "index.js") };
}
const envFor = (bin) => (WIN ? { PATH: bin, PATHEXT: ".CMD" } : { PATH: bin });
const project = () => makeTempDir("proj-installed-");
const fileLink = (t, target, link) => {
  try {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link, "file");
    return true;
  } catch {
    t.skip("file symlinks need developer mode on this box");
    return false;
  }
};

test("precedence: mcp-external > legacy > global > path; the entry is the validated realpath", () => {
  const root = project();
  const g = globalSibling("4.5.0");
  const env = envFor(g.bin);
  let r = resolveInstalled(PKG, BIN, { root, env });
  assert.deepEqual([r.hit.from, r.hit.version, r.hit.entry], ["global", "4.5.0", real(g.entry)]);
  local(root, ".playdreams/mcp-servers", "3.2.3");
  r = resolveInstalled(PKG, BIN, { root, env });
  assert.deepEqual([r.hit.from, r.hit.version], ["legacy", "3.2.3"]);
  const e = local(root, ".playdreams/mcp-external", "4.4.4");
  r = resolveInstalled(PKG, BIN, { root, env });
  assert.deepEqual([r.hit.from, r.hit.version, r.hit.entry], ["mcp-external", "4.4.4", real(e)]);
  assert.deepEqual(r.rejected, []);
  // A PATH command whose package cannot be read (a Volta/pnpm shim): `path`, version unknown.
  const shimOnly = makeTempDir("glob-shim-");
  put(join(shimOnly, WIN ? `${BIN}.cmd` : BIN), "@echo off\n");
  const p = resolveInstalled(PKG, BIN, { root: project(), env: envFor(shimOnly) });
  assert.deepEqual([p.hit.from, p.hit.version], ["path", null]);
  assert.ok(p.hit.command);
  assert.deepEqual(resolveInstalled(PKG, BIN, { root: project(), env: { PATH: "" } }).hit, null);
});

test("POSIX npm layout: <prefix>/bin/<name> symlinks into <prefix>/lib/node_modules", (t) => {
  const prefix = makeTempDir("glob-prefix-");
  const entry = pkgAt(join(prefix, "lib", "node_modules", ...PKG.split("/")), "4.6.0");
  const shim = join(prefix, "bin", WIN ? `${BIN}.cmd` : BIN);
  if (!fileLink(t, entry, shim)) return;
  const r = resolveInstalled(PKG, BIN, { root: project(), env: envFor(join(prefix, "bin")) });
  assert.deepEqual([r.hit.from, r.hit.version, r.hit.entry], ["global", "4.6.0", real(entry)]);
});

test("local entry hop: a bin of ../x.js is rejected, falls through, and leaves a note", () => {
  const root = project();
  const dir = join(root, ".playdreams/mcp-external/node_modules", ...PKG.split("/"));
  manifest(dir, "4.4.4", "../../../../evil.js");
  put(join(root, ".playdreams/evil.js"));
  const hit = resolve(PKG, BIN, { tree: join(root, ".playdreams/mcp-external") });
  assert.equal(hit.entry, null, "today's resolve() closes the bin-escape gap too");
  assert.match(hit.rejected, /leaves the package dir/);
  const g = globalSibling("4.5.0");
  const r = resolveInstalled(PKG, BIN, { root, env: envFor(g.bin) });
  assert.equal(r.hit.from, "global");
  assert.match(r.rejected.join(), /^rejected: mcp-external entry/);
});

test("local entry hop: an entry symlinked out of the package dir, or dangling, is rejected", (t) => {
  const root = project();
  const dir = join(root, ".playdreams/mcp-external/node_modules", ...PKG.split("/"));
  manifest(dir, "4.4.4");
  const outside = put(join(makeTempDir("elsewhere-"), "x.js"));
  if (!fileLink(t, outside, join(dir, "dist", "index.js"))) return;
  let r = resolveInstalled(PKG, BIN, { root, env: { PATH: "" } });
  assert.equal(r.hit, null);
  assert.match(r.rejected.join(), /mcp-external entry/);
  const root2 = project();
  const dir2 = join(root2, ".playdreams/mcp-external/node_modules", ...PKG.split("/"));
  manifest(dir2, "4.4.4");
  fileLink(t, join(dir2, "dist", "gone.js"), join(dir2, "dist", "index.js"));
  r = resolveInstalled(PKG, BIN, { root: root2, env: { PATH: "" } });
  assert.equal(r.hit, null);
  assert.match(r.rejected.join(), /mcp-external entry \(missing or unresolvable\)/);
});

test("local package-dir hop: a package dir linked out of its tree is rejected", () => {
  const root = project();
  const elsewhere = makeTempDir("elsewhere-pkg-");
  pkgAt(elsewhere, "4.4.4");
  const link = join(root, ".playdreams/mcp-external/node_modules", ...PKG.split("/"));
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(elsewhere, link, "junction");
  const r = resolveInstalled(PKG, BIN, { root, env: { PATH: "" } });
  assert.equal(r.hit, null);
  assert.match(r.rejected.join(), /mcp-external package dir \(outside its tree\)/);
});

test("global package-dir hop: a package dir linked INTO the project is rejected", () => {
  const root = project();
  const planted = join(root, "planted");
  pkgAt(planted, "9.9.9");
  const g = globalSibling(null, { pkgDir: planted });
  const r = resolveInstalled(PKG, BIN, { root, env: envFor(g.bin) });
  assert.equal(r.hit, null, "never degrades to the shim either");
  assert.match(r.rejected.join(), /global shim target \(inside the project\)/);
});

test("global entry hop: a bin leaving the package dir, or an entry linked into the project, is rejected", (t) => {
  const root = project();
  const g = globalSibling("4.5.0");
  manifest(g.dir, "4.5.0", "../../../outside.js");
  put(join(g.bin, "..", "outside.js"));
  let r = resolveInstalled(PKG, BIN, { root, env: envFor(g.bin) });
  assert.equal(r.hit, null);
  assert.match(r.rejected.join(), /global entry/);
  const g2 = globalSibling("4.5.0");
  const planted = put(join(root, "planted.js"));
  nodeFs.rmSync(g2.entry);
  if (!fileLink(t, planted, g2.entry)) return;
  r = resolveInstalled(PKG, BIN, { root, env: envFor(g2.bin) });
  assert.equal(r.hit, null);
  assert.match(r.rejected.join(), /global shim target \(inside the project\)/);
});

test("global shim hop: a shim on PATH that resolves into the project is never used", (t) => {
  const root = project();
  const planted = put(join(root, "shim", WIN ? `${BIN}.cmd` : BIN), "@echo off\n");
  const bin = makeTempDir("glob-link-");
  if (!fileLink(t, planted, join(bin, WIN ? `${BIN}.cmd` : BIN))) return;
  const r = resolveInstalled(PKG, BIN, { root, env: envFor(bin) });
  assert.equal(r.hit, null);
});

test("UNC and device paths are rejected at every hop (a realpath that turns into one too)", () => {
  for (const p of ["\\\\server\\share\\x", "//server/share/x", "\\\\?\\C:\\x", "\\\\.\\pipe\\x"]) {
    assert.equal(realHop(nodeFs, p), null, p);
    assert.equal(insideRoot(p, project()), true, `${p} counts as inside (refused)`);
  }
  const uncAt = (needle) => {
    const hit = typeof needle === "function" ? needle : (p) => String(p).includes(needle);
    const native = (p) => (hit(p) ? "\\\\server\\share\\x" : realpathSync.native(p));
    return { ...nodeFs, realpathSync: Object.assign(native, { native }) };
  };
  // local: the tree, the package dir and the entry, each in its own case
  for (const needle of ["mcp-external", "context7-mcp", "index.js"]) {
    const root = project();
    local(root, ".playdreams/mcp-external", "4.4.4");
    const r = resolveInstalled(PKG, BIN, { root, env: { PATH: "" }, fs: uncAt(needle) });
    assert.equal(r.hit, null, needle);
    assert.match(r.rejected.join(), /rejected: mcp-external/, needle);
  }
  // global: the shim, the shim's target, the package dir — each in its own case
  const same = (a) => (p) => String(p).toLowerCase() === String(a).toLowerCase();
  for (const [needle, hop] of [
    [(g) => (WIN ? `${BIN}.cmd` : join(g.bin, BIN)), "global shim"],
    [() => "index.js", "global shim target"],
    [(g) => same(g.dir), "global package dir"],
  ]) {
    const g = globalSibling("4.5.0");
    const fs = uncAt(needle(g));
    const r = resolveInstalled(PKG, BIN, { root: project(), env: envFor(g.bin), fs });
    assert.equal(r.hit, null, hop);
    assert.match(r.rejected.join(), new RegExp(hop), hop);
  }
});
