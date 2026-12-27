import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { evaluateRun, runBatchCompile, scanCompileLog } from "./unity-batch-compile.mjs";
import {
  detectProjectLock,
  editorInstanceLock,
  extractProjectPath,
  parseProcessList,
  processLock,
} from "./unity-project-lock.mjs";
import { BATCH_COMPILE_RECORD, writeBatchCompileRecord } from "./unity-verify-record.mjs";

const PROJ_WIN = "C:\\games\\MyGame";
const PROJ = "/home/dev/games/MyGame";
const CS0619 =
  "Assets/Scripts/Player.cs(12,9): error CS0619: 'Foo.Bar()' is obsolete: 'Use Baz'\nScripts have compiler errors.\n";
const CLEAN_LOG = "Refreshing native plugins\nExiting batchmode successfully now!\n";
const editorInstance = (pid) => () => JSON.stringify({ process_id: pid, version: "6000.0.40f1" });
const noFile = () => {
  throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
};

test("a log with CS0619 and exit 0 is a fail", () => {
  const scan = scanCompileLog(CS0619);
  assert.equal(scan.errors.length, 1);
  assert.equal(scan.errors[0].code, "CS0619");
  assert.equal(scan.errors[0].line, 12);
  const r = evaluateRun({ log: CS0619, exitCode: 0 });
  assert.equal(r.status, "fail");
  assert.match(r.reason, /CS0619/);
});

test("'Scripts have compiler errors' with no CS line is a fail", () => {
  const r = evaluateRun({ log: "Scripts have compiler errors.\n", exitCode: 0 });
  assert.equal(r.status, "fail");
});

test("a clean log WITH the completion marker and exit 0 passes; a nonzero exit fails", () => {
  assert.equal(evaluateRun({ log: CLEAN_LOG, exitCode: 0 }).status, "pass");
  assert.equal(evaluateRun({ log: CLEAN_LOG, exitCode: 1 }).status, "fail");
});

test("absent log evidence is unverifiable, never a pass", () => {
  // An empty/clean string with exit 0 used to pass: no marker means no evidence the compile finished.
  assert.equal(evaluateRun({ log: "", exitCode: 0 }).status, "unverifiable");
  assert.equal(
    evaluateRun({ log: "Refreshing native plugins\n", exitCode: 0 }).status,
    "unverifiable",
  );
  for (const logStatus of ["missing", "stale", "unreadable"]) {
    const r = evaluateRun({ log: CLEAN_LOG, logStatus, exitCode: 0 });
    assert.equal(r.status, "unverifiable", logStatus);
    assert.match(r.reason, new RegExp(logStatus));
  }
  assert.equal(evaluateRun({ log: null, exitCode: 0 }).status, "unverifiable");
});

test("EditorInstance.json with a live pid blocks: editor open on this project", () => {
  const lock = editorInstanceLock(PROJ, { readFile: editorInstance(4242), isAlive: () => true });
  assert.equal(lock.locked, true);
  assert.equal(lock.pid, 4242);
  const r = detectProjectLock(PROJ, {
    platform: "linux",
    readFile: editorInstance(4242),
    isAlive: (pid) => pid === 4242,
    listProcesses: () => [],
  });
  assert.equal(r.blocked, true);
  assert.equal(r.reason, "editor open on this project");
  assert.equal(r.source, "EditorInstance.json");
});

test("a stale EditorInstance.json pid is not a lock", () => {
  const r = detectProjectLock(PROJ, {
    platform: "linux",
    readFile: editorInstance(4242),
    isAlive: () => false,
    listProcesses: () => [],
  });
  assert.equal(r.blocked, false);
});

test("a Unity editor on an UNRELATED project is not a lock", () => {
  const procs = parseProcessList(
    "  PID COMMAND\n  900 /Applications/Unity/Hub/Editor/6000.0.40f1/Unity.app/Contents/MacOS/Unity -projectpath /home/dev/games/Other -useHub\n",
    "darwin",
  );
  assert.equal(procs.length, 1);
  assert.equal(processLock(PROJ, procs, "darwin"), null);
  const r = detectProjectLock(PROJ, {
    platform: "darwin",
    readFile: noFile,
    isAlive: () => true,
    listProcesses: () => procs,
  });
  assert.equal(r.blocked, false);
});

test("a batchmode Unity process on an unrelated project is not a lock", () => {
  const procs = [
    {
      pid: 77,
      command:
        '"C:\\Program Files\\Unity\\Hub\\Editor\\6000.0.40f1\\Editor\\Unity.exe" -batchmode -quit -projectPath "C:\\games\\MyGame2" -logFile x.log',
    },
  ];
  assert.equal(processLock(PROJ_WIN, procs, "win32"), null);
});

test("a Unity process on the target -projectPath is a lock (case/sep-insensitive on Windows)", () => {
  const procs = [
    {
      pid: 88,
      command:
        '"C:\\Program Files\\Unity\\Hub\\Editor\\6000.0.40f1\\Editor\\Unity.exe" -projectpath "c:/games/mygame/" -useHub',
    },
  ];
  const lock = processLock(PROJ_WIN, procs, "win32");
  assert.equal(lock.pid, 88);
  const r = detectProjectLock(PROJ_WIN, {
    platform: "win32",
    readFile: noFile,
    isAlive: () => false,
    listProcesses: () => procs,
  });
  assert.equal(r.blocked, true);
  assert.equal(r.source, "process-list");
});

test("an unquoted posix -projectPath with spaces is read up to the next flag", () => {
  assert.equal(
    extractProjectPath("/opt/Unity/Editor/Unity -projectPath /home/dev/My Game -logFile -"),
    "/home/dev/My Game",
  );
});

test("Windows CIM JSON (single object or array) parses", () => {
  const one = JSON.stringify({ ProcessId: 5, CommandLine: "Unity.exe -projectPath C:\\a" });
  assert.equal(parseProcessList(one, "win32")[0].pid, 5);
  const many = JSON.stringify([
    { ProcessId: 5, CommandLine: null },
    { ProcessId: 6, CommandLine: "x" },
  ]);
  assert.equal(parseProcessList(many, "win32").length, 1);
});

test("a log containing 'another Unity instance' is blocked", () => {
  const r = evaluateRun({
    log: "It looks like another Unity instance is running with this project open.\n",
    exitCode: 1,
  });
  assert.equal(r.status, "blocked");
});

test("a stale artifact mtime fails the run", () => {
  const r = evaluateRun({
    log: CLEAN_LOG,
    exitCode: 0,
    runStartedMs: 2_000_000,
    artifact: { path: "/out/game.apk", mtimeMs: 1_000_000 },
  });
  assert.equal(r.status, "fail");
  assert.match(r.reason, /predates/);
  const missing = evaluateRun({
    log: CLEAN_LOG,
    exitCode: 0,
    runStartedMs: 2_000_000,
    artifact: { path: "/out/game.apk", mtimeMs: null },
  });
  assert.equal(missing.status, "fail");
  const fresh = evaluateRun({
    log: CLEAN_LOG,
    exitCode: 0,
    runStartedMs: 2_000_000,
    artifact: { path: "/out/game.apk", mtimeMs: 2_500_000 },
  });
  assert.equal(fresh.status, "pass");
});

test("the result is recorded through unity-verify-record", () => {
  const root = makeTempDir("pd-unity-batch-");
  try {
    const w = writeBatchCompileRecord(evaluateRun({ log: CS0619, exitCode: 0 }), { root });
    assert.equal(w.ok, true);
    const rec = JSON.parse(readFileSync(path.join(root, BATCH_COMPILE_RECORD), "utf8"));
    assert.equal(rec.ok, false);
    assert.equal(rec.status, "fail");
    assert.equal(rec.errors[0].code, "CS0619");
    assert.ok(rec.ranAt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runBatchCompile never spawns Unity when the project is locked", () => {
  let spawned = false;
  const r = runBatchCompile({
    unity: "/opt/Unity",
    projectPath: PROJ,
    logFile: "/tmp/u.log",
    deps: {
      lock: {
        platform: "linux",
        readFile: editorInstance(1),
        isAlive: () => true,
        listProcesses: () => [],
      },
      spawn: () => {
        spawned = true;
        return { status: 0 };
      },
    },
  });
  assert.equal(r.status, "blocked");
  assert.equal(spawned, false);
});

test("runBatchCompile passes the batch args without a shell and reads the run's log", () => {
  let seen;
  const r = runBatchCompile({
    unity: "/opt/Unity",
    projectPath: PROJ,
    logFile: "/tmp/u.log",
    deps: {
      lock: { platform: "linux", readFile: noFile, isAlive: () => false, listProcesses: () => [] },
      spawn: (bin, args, opts) => {
        seen = { bin, args, opts };
        return { status: 0 };
      },
      readLog: () => CS0619,
      removeLog: () => {},
      logMtime: () => 2000,
      now: () => 1000,
    },
  });
  assert.deepEqual(seen.args, [
    "-batchmode",
    "-quit",
    "-nographics",
    "-projectPath",
    PROJ,
    "-logFile",
    "/tmp/u.log",
  ]);
  assert.notEqual(seen.opts?.shell, true);
  assert.equal(r.status, "fail");
});

test("a time limit is no failure, unless the log already holds compile errors", () => {
  const run = (log) =>
    runBatchCompile({
      unity: "/opt/Unity",
      projectPath: PROJ,
      logFile: "/tmp/u.log",
      deps: {
        lock: {
          platform: "linux",
          readFile: noFile,
          isAlive: () => false,
          listProcesses: () => [],
        },
        spawn: () => ({
          status: null,
          error: Object.assign(new Error("x"), { code: "ETIMEDOUT" }),
        }),
        readLog: () => log,
        removeLog: () => {},
        logMtime: () => 2000,
        now: () => 1000,
      },
    });
  const late = run("Refreshing native plugins\n");
  assert.equal(late.status, "unverifiable");
  assert.match(late.reason, /not finished: Unity reached the limit/);
  assert.equal(run(CS0619).status, "fail");
});

// Real files: the prior log is deleted before launch, so only this run can supply the evidence.
function realRun(logFile, { write, removeLog, now } = {}) {
  return runBatchCompile({
    unity: "/opt/Unity",
    projectPath: PROJ,
    logFile,
    deps: {
      lock: { platform: "linux", readFile: noFile, isAlive: () => false, listProcesses: () => [] },
      spawn: () => {
        write?.();
        return { status: 0 };
      },
      ...(removeLog ? { removeLog } : {}),
      ...(now ? { now } : {}),
    },
  });
}

test("runBatchCompile: a missing log (Unity wrote none) is unverifiable", () => {
  const dir = makeTempDir("pd-unity-log-");
  try {
    const r = realRun(path.join(dir, "u.log"));
    assert.equal(r.status, "unverifiable");
    assert.equal(r.logStatus, "missing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runBatchCompile: a stale prior log is deleted before launch, never read as this run", () => {
  const dir = makeTempDir("pd-unity-log-");
  const logFile = path.join(dir, "u.log");
  try {
    writeFileSync(logFile, CLEAN_LOG); // a previous run's successful log
    const r = realRun(logFile);
    assert.equal(r.status, "unverifiable");
    assert.equal(existsSync(logFile), false, "the prior log is removed before launch");
    // Undeletable prior log whose mtime never moves: stale.
    writeFileSync(logFile, CLEAN_LOG);
    const s = realRun(logFile, {
      removeLog: () => {
        throw new Error("EPERM");
      },
    });
    assert.equal(s.status, "unverifiable");
    assert.equal(s.logStatus, "stale");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runBatchCompile: an unreadable log is unverifiable; a fresh marked log passes", () => {
  const dir = makeTempDir("pd-unity-log-");
  const logFile = path.join(dir, "u.log");
  try {
    // A directory at the log path: it exists with a fresh mtime but cannot be read as a file.
    const u = realRun(logFile, { write: () => mkdirSync(logFile) });
    assert.equal(u.status, "unverifiable");
    assert.equal(u.logStatus, "unreadable");
    rmSync(logFile, { recursive: true, force: true });
    const ok = realRun(logFile, { write: () => writeFileSync(logFile, CLEAN_LOG) });
    assert.equal(ok.status, "pass", ok.reason);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Package Manager resolution error names the missing package (observed on 6000.3)", () => {
  const log =
    "An error occurred while resolving packages:\n  Project has invalid dependencies:\n    extensions.unity.playerprefsex (dependency): Package [extensions.unity.playerprefsex@2.1.5] cannot be found\nExiting without the bug reporter. Application will terminate with return code 1\n";
  const r = evaluateRun({ log, exitCode: 1 });
  assert.equal(r.status, "fail");
  assert.match(r.reason, /Package Manager could not resolve/);
});
