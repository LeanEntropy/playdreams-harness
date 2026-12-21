// The ledger migration and every ledger appender share ONE lock: a publish row appended while the
// migration is between its read and its replace is never lost, and two migrations racing each
// other leave every row exactly once. Real child processes do the concurrent half; the parent's
// migration pauses inside its read -> replace window (an injected fs) until the child has started.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import nodeFs, { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { sleepSync } from "./memory-lock.mjs";
import { LEGACY_LEDGER, migrateLegacyLedger, RELEASE_LEDGER } from "./release-ledger-migrate.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const here = (f) => pathToFileURL(join(import.meta.dirname, f)).href;
const OLD = '{"kind":"publish","id":"old"}';
const NEW = '{"kind":"publish","id":"landed-at-new-home"}';

function project() {
  const root = makeTempDir("pd-relrace-");
  mkdirSync(join(root, ".playdreams/var/dani"), { recursive: true });
  mkdirSync(join(root, ".playdreams/var/release"), { recursive: true });
  writeFileSync(join(root, LEGACY_LEDGER), `${OLD}\n`);
  writeFileSync(join(root, RELEASE_LEDGER), `${NEW}\n`);
  return root;
}

/** Start `src` (an ES module body) in a child; it writes `ready` just before its contended call. */
function child(root, src) {
  const ready = join(root, "child.ready");
  const code = `import { writeFileSync } from "node:fs";\n${src.replaceAll("READY", JSON.stringify(ready))}`;
  const p = spawn(process.execPath, ["--input-type=module", "-e", code], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let err = "";
  p.stderr.on("data", (d) => {
    err += d;
  });
  const done = new Promise((res) => p.on("exit", (status) => res({ status, err })));
  return { ready, done };
}

/** An fs whose first read of the release ledger waits until `ready` exists, then a bit more. */
function pausingFs(ready) {
  let paused = false;
  return {
    ...nodeFs,
    readFileSync(p, ...rest) {
      const out = nodeFs.readFileSync(p, ...rest);
      if (!paused && String(p).replaceAll("\\", "/").endsWith(RELEASE_LEDGER)) {
        paused = true;
        for (let i = 0; i < 300 && !existsSync(ready); i++) sleepSync(50);
        sleepSync(400); // the child is now inside its append / migration attempt
      }
      return out;
    },
  };
}

const rows = (root) => readFileSync(join(root, RELEASE_LEDGER), "utf8").split("\n").filter(Boolean);

test("a publish row appended during the migration's read -> replace window is kept", async () => {
  const root = project();
  const c = child(
    root,
    `const { recordPublish } = await import(${JSON.stringify(here("../publish-ledger.mjs"))});
     writeFileSync(READY, "1");
     recordPublish({ root: ${JSON.stringify(root)}, store: "play", track: "internal", mode: "upload", id: "racing-push" });`,
  );
  const r = migrateLegacyLedger(root, pausingFs(c.ready));
  const { status, err } = await c.done;
  assert.equal(status, 0, err);
  assert.equal(r.merged, true);
  const ids = rows(root).map((l) => JSON.parse(l).id);
  assert.deepEqual(ids.slice(0, 2), ["old", "landed-at-new-home"]);
  assert.ok(ids.includes("racing-push"), `the racing append survived: ${ids}`);
  assert.equal(existsSync(join(root, LEGACY_LEDGER)), false);
});

test("two migrations racing each other: every row exactly once, no crash", async () => {
  const root = project();
  const c = child(
    root,
    `const { migrateLegacyLedger } = await import(${JSON.stringify(here("release-ledger-migrate.mjs"))});
     writeFileSync(READY, "1");
     migrateLegacyLedger(${JSON.stringify(root)});`,
  );
  const r = migrateLegacyLedger(root, pausingFs(c.ready));
  const { status, err } = await c.done;
  assert.equal(status, 0, err);
  assert.equal(r.merged, true);
  assert.deepEqual(rows(root), [OLD, NEW]);
  assert.equal(existsSync(join(root, LEGACY_LEDGER)), false);
});
