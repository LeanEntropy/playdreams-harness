import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { HARNESS_ROOT } from "../paths.mjs";
import { lockAndroid } from "./android-lock.mjs";
import { spawn, spawnSync } from "./env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const release = () => join(makeTempDir("andlock-"), "release/my-game");
const lockFile = (home) => join(home, "builds/.android-lock");
const plant = (home, body) => {
  mkdirSync(join(home, "builds"), { recursive: true });
  writeFileSync(lockFile(home), typeof body === "string" ? body : JSON.stringify(body));
};
const holder = (home) => JSON.parse(readFileSync(lockFile(home), "utf8"));
const fast = { identity: () => "me" };

test("the lock names its process and is gone after it is let go", () => {
  const home = release();
  const free = lockAndroid(home, fast);
  assert.equal(holder(home).pid, process.pid);
  free();
  assert.equal(existsSync(lockFile(home)), false);
  lockAndroid(home, fast)();
});

test("the lock of a process that ended is taken over", () => {
  const home = release();
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  plant(home, { pid, identity: "x", what: "build", token: "old" });
  const free = lockAndroid(home, fast);
  assert.equal(holder(home).pid, process.pid);
  assert.deepEqual(readdirSync(join(home, "builds")), [".android-lock"], "no marker is left");
  free();
});

test("a process ID that now belongs to another program does not keep the lock", () => {
  const home = release();
  plant(home, { pid: process.ppid, identity: "win:1", what: "build", token: "old" });
  lockAndroid(home)();
});

test("a lock file that never got its content is taken over, but not while it is new", () => {
  const home = release();
  plant(home, "");
  const old = new Date(Date.now() - 60_000);
  utimesSync(lockFile(home), old, old);
  lockAndroid(home, fast)();
  plant(home, "");
  const said = [];
  // It becomes readable, and its process has ended, while this build waits.
  const say = (m) => {
    said.push(m);
    plant(home, { pid: 999_999_999, token: "late" });
  };
  lockAndroid(home, { ...fast, say })();
  assert.equal(said.length, 1);
});

test("a build that died while taking over does not block the next one", () => {
  const home = release();
  plant(home, { pid: 999_999_999, token: "dead" });
  const marker = `${lockFile(home)}.dead`;
  writeFileSync(marker, "{}");
  const old = new Date(Date.now() - 60_000);
  utimesSync(marker, old, old);
  lockAndroid(home, fast)();
  assert.deepEqual(readdirSync(join(home, "builds")), []);
});

test("letting go never removes the lock of the next build", () => {
  const home = release();
  const free = lockAndroid(home, fast);
  plant(home, { pid: process.pid, token: "next" });
  free();
  assert.equal(holder(home).token, "next");
});

test("a live run is not waited for", () => {
  const home = release();
  plant(home, { pid: process.pid, identity: "me", what: "live run", token: "t" });
  assert.throws(() => lockAndroid(home, fast), /live run.*Ctrl\+C/);
});

test("many builds that all find a dead lock still run one at a time", {
  timeout: 120_000,
}, async () => {
  const home = release();
  plant(home, { pid: 999_999_999, token: "dead" });
  const module = pathToFileURL(join(HARNESS_ROOT, ".playdreams/scripts/lib/android-lock.mjs")).href;
  const body = `
    import { lockAndroid } from ${JSON.stringify(module)};
    import { appendFileSync } from "node:fs";
    const [home, log] = process.argv.slice(1);
    for (let i = 0; i < 5; i++) {
      const free = lockAndroid(home, { identity: () => "x" });
      appendFileSync(log, "in " + process.pid + "\\n");
      await new Promise((r) => setTimeout(r, 15));
      appendFileSync(log, "out " + process.pid + "\\n");
      free();
    }`;
  const log = join(home, "log.txt");
  const codes = await Promise.all(
    Array.from({ length: 4 }, () => {
      const args = ["--input-type=module", "-e", body, home, log];
      const child = spawn(process.execPath, args, { env: spawnEnvForTests(), stdio: "inherit" });
      return new Promise((done) => child.on("exit", done));
    }),
  );
  assert.deepEqual(codes, [0, 0, 0, 0]);
  const lines = readFileSync(log, "utf8").trim().split("\n");
  assert.equal(lines.length, 40);
  for (let i = 0; i < lines.length; i += 2)
    assert.equal(lines[i + 1], lines[i].replace("in", "out"), `line ${i}`);
});

test("a build that goes on after its lock died is waited for", () => {
  const home = release();
  plant(home, { pid: 999_999_999, what: "build", token: "dead" });
  const said = [];
  let looks = 0;
  const building = () => (++looks < 3 ? { pid: 4711 } : null);
  const free = lockAndroid(home, { ...fast, building, say: (m) => said.push(m) });
  assert.equal(looks, 3);
  assert.equal(said.length, 1);
  assert.match(said[0], /earlier build.*4711/);
  free();
});
