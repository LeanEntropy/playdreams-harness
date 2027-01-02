import assert from "node:assert/strict";
import { test } from "node:test";
import { commandTouchesSecret } from "../block-secret-reads.mjs";
import { absoluteOf, globToRegex, operandReachesKeyFile } from "./key-path-glob.mjs";

const enoent = () => {
  throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
};
const noFs = { lstatSync: enoent, realpathSync: { native: enoent } };
const POSIX = { platform: "linux", home: "/home/a", cwd: "/work/proj", env: {}, fs: noFs };
const WIN = { platform: "win32", home: "C:/Users/a", cwd: "C:/work/proj", env: {}, fs: noFs };
const BRACED_HOME = ["$", "{HOME}"].join(""); // the shell's `${HOME}`, spelled apart for the linter

test("globToRegex: * ? [..] [!..] {a,b} and ** keep to path segments", () => {
  const o = { platform: "linux" };
  assert.equal(globToRegex("/a/*", o).test("/a/b"), true);
  assert.equal(globToRegex("/a/*", o).test("/a/b/c"), false);
  assert.equal(globToRegex("/a/b?", o).test("/a/bc"), true);
  assert.equal(globToRegex("/a/[bc]x", o).test("/a/cx"), true);
  assert.equal(globToRegex("/a/[!b]x", o).test("/a/bx"), false);
  assert.equal(globToRegex("/a/{b,c{d,e}}", o).test("/a/ce"), true);
  assert.equal(globToRegex("/a/**", o).test("/a/b/c"), true);
  assert.equal(globToRegex("/A/*", o).test("/a/b"), false);
  assert.equal(globToRegex("/A/*", { platform: "win32" }).test("/a/b"), true);
});

test("absoluteOf expands every home spelling and resolves relative operands", () => {
  const o = { home: "/home/a", cwd: "/work/proj" };
  for (const s of ["~/x", "$HOME/x", `${BRACED_HOME}/x`, "%USERPROFILE%/x", "$env:USERPROFILE\\x"])
    assert.equal(absoluteOf(s, o), "/home/a/x", s);
  assert.equal(absoluteOf("./a/../b/*", o), "/work/proj/b/*");
  assert.equal(absoluteOf("C:\\x\\y", o), "C:/x/y");
});

test("globs that reach the real key paths block", () => {
  for (const cmd of [
    "cat ~/.play*/auth/*",
    "cat ~/.playdreams/a*/pd*",
    "cat ~/*/auth/pd-key.json",
    "cat ~/.playdreams/{auth,x}/*",
    "cat ~/.{playdreams,y}/{auth,x}/*.json",
    "cat %USERPROFILE%/.playdreams/auth/*",
    "cat $HOME/.playdreams/au?h/*",
    `cat ${BRACED_HOME}/.play*/*/*`,
    "cat ~/.playdreams/auth/pd-key.json.[0-9]*",
    "cat /home/a/**",
    "cp -r ~/.play* /tmp/x",
    "cp -r ~/.playdreams /tmp/x",
    "cp -r ~/.playdreams/auth /tmp/x",
  ])
    assert.equal(commandTouchesSecret(cmd, POSIX), true, cmd);
  const rel = { ...POSIX, cwd: "/home/a" };
  assert.equal(commandTouchesSecret("cat .play*/auth/*", rel), true);
  assert.equal(commandTouchesSecret("cat */*/*", rel), true);
  assert.equal(commandTouchesSecret("cat */*/k*", rel), false, "k* can never be pd-key.json");
});

test("the override key file is matched too", () => {
  const o = { ...POSIX, env: { PLAYDREAMS_MCP_TOKEN_FILE: "/srv/k/pd-key.json" } };
  for (const cmd of [
    "cat /srv/k/*",
    "cat /srv/*/[p]*",
    "cp -r /srv/k /tmp/x",
    "cat /s*/k/*.pending",
  ])
    assert.equal(commandTouchesSecret(cmd, o), true, cmd);
  assert.equal(commandTouchesSecret("cat /srv/k/*", POSIX), false, "no override: an ordinary dir");
});

test("Windows spellings match case-insensitively", () => {
  for (const cmd of [
    "Get-Content $env:USERPROFILE\\.playdreams\\auth\\*",
    "Get-Content %USERPROFILE%\\.play*\\auth\\*",
    "cat C:/USERS/A/.PlayDreams/Auth/*",
  ])
    assert.equal(commandTouchesSecret(cmd, WIN), true, cmd);
  assert.equal(operandReachesKeyFile("C:/Users/a/Documents/*", WIN), false);
});

test("ordinary globs still pass", () => {
  for (const cmd of [
    "cat .playdreams/scripts/*",
    "ls ~/*.txt",
    "cat ~/*.txt",
    "cat *.json",
    "cat ~/docs/*",
    "cat /work/proj/src/{a,b}/*.mjs",
    "node .playdreams/scripts/pd-key.mjs status",
  ])
    assert.equal(commandTouchesSecret(cmd, POSIX), false, cmd);
  assert.equal(commandTouchesSecret("cat .playdreams/scripts/*", WIN), false);
});
