import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeWinFs } from "./fake-win-fs.mjs";
import { shimTarget } from "./npm-shim-target.mjs";

const NPM = "C:\\Users\\u\\AppData\\Roaming\\npm";
const SHIM = `${NPM}\\claude.cmd`;
const NODE = "C:\\Program Files\\nodejs\\node.exe";

// npm cmd-shim's output for a node script and for a native binary.
const jsShim = (rel) =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*`,
    "",
  ].join("\r\n");
const exeShim = (rel) =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    `"%dp0%\\${rel}"   %*`,
    "",
  ].join("\r\n");

const CLI = "node_modules\\@anthropic-ai\\claude-code\\cli.js";
const BIN = "node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";

test("an npm shim for a cli.js resolves to node running that script", () => {
  const fs = fakeWinFs({ [SHIM]: jsShim(CLI), [`${NPM}\\${CLI}`]: "" });
  assert.deepEqual(shimTarget(SHIM, fs, NODE), { file: NODE, args: [`${NPM}\\${CLI}`] });
});

test("an npm shim for a native binary resolves to that .exe", () => {
  const fs = fakeWinFs({ [SHIM]: exeShim(BIN), [`${NPM}\\${BIN}`]: "" });
  assert.deepEqual(shimTarget(SHIM, fs, NODE), { file: `${NPM}\\${BIN}` });
});

test("the older %~dp0 spelling resolves too", () => {
  const fs = fakeWinFs({ [SHIM]: `@"%~dp0\\${BIN}" %*\r\n`, [`${NPM}\\${BIN}`]: "" });
  assert.deepEqual(shimTarget(SHIM, fs, NODE), { file: `${NPM}\\${BIN}` });
});

test("a foreign .cmd (not an npm shim) is null", () => {
  const foreign = '@echo off\r\n"C:\\Tools\\claude\\claude.exe" %*\r\n';
  const fs = fakeWinFs({ [SHIM]: foreign, "C:\\Tools\\claude\\claude.exe": "" });
  assert.equal(shimTarget(SHIM, fs, NODE), null);
  assert.equal(shimTarget(SHIM, fakeWinFs({ [SHIM]: "@echo hi\r\n" }), NODE), null);
});

test("a target outside the shim's own directory tree is null (..\\ and a junction out)", () => {
  const evil = "C:\\Users\\u\\AppData\\Local\\Temp\\evil.exe";
  const fs1 = fakeWinFs({ [SHIM]: exeShim("..\\..\\Local\\Temp\\evil.exe"), [evil]: "" });
  assert.equal(shimTarget(SHIM, fs1, NODE), null);
  const fs2 = fakeWinFs(
    { [SHIM]: exeShim(BIN), [`${NPM}\\${BIN}`]: "" },
    { [`${NPM}\\node_modules`]: "D:\\elsewhere" },
  );
  assert.equal(shimTarget(SHIM, fs2, NODE), null);
});

test("a missing target, a missing shim, a non-exe/js target or no %* is null", () => {
  assert.equal(shimTarget(SHIM, fakeWinFs({ [SHIM]: exeShim(BIN) }), NODE), null);
  assert.equal(shimTarget(SHIM, fakeWinFs({}), NODE), null);
  const ps = "node_modules\\x\\run.ps1";
  const psFs = fakeWinFs({ [SHIM]: exeShim(ps), [`${NPM}\\${ps}`]: "" });
  assert.equal(shimTarget(SHIM, psFs, NODE), null);
  const noArgs = exeShim(BIN).replace("%*", "");
  assert.equal(shimTarget(SHIM, fakeWinFs({ [SHIM]: noArgs, [`${NPM}\\${BIN}`]: "" }), NODE), null);
});
