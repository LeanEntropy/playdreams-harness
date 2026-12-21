// Taking over an abandoned reclaim directory (lib/pd-key-lock.mjs): an atomic rename to a unique
// name, so two processes taking it over at once never both hold it. No network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { _lockInternals as L, lockPathFor, RECLAIM_STALE_MS } from "./pd-key-lock.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const LOCK_MODULE = pathToFileURL(join(import.meta.dirname, "pd-key-lock.mjs")).href;
// An abandoned reclaim directory (older than RECLAIM_STALE_MS) beside a key file's lock.
function abandoned() {
  const lock = lockPathFor(join(makeTempDir("pdkey-reclaim-"), "auth", "pd-key.json"));
  const dir = L.reclaimPathFor(lock);
  mkdirSync(dir, { recursive: true });
  const old = (Date.now() - RECLAIM_STALE_MS - 5000) / 1000;
  utimesSync(dir, old, old);
  return { lock, dir };
}

test("two take-overs of an abandoned reclaim directory: the second renames a fresh one and gives it back", () => {
  const { lock, dir } = abandoned();
  let b = null;
  // A has judged the directory stale; before its rename, B takes it over completely.
  L.setHooks({
    beforeTakeover: () => {
      L.setHooks({});
      b = L.takeReclaim(lock);
    },
  });
  try {
    const a = L.takeReclaim(lock);
    assert.equal(b, true, "B took the abandoned directory over");
    assert.equal(
      a,
      false,
      "A renamed B's fresh directory, saw it was not the one judged, gave it back",
    );
    assert.ok(existsSync(dir), "B still holds the reclaim directory");
    const left = readdirSync(dirname(dir)).filter((n) => n.startsWith(`${basename(dir)}.`));
    assert.deepEqual(left, [], "no renamed directory is left behind");
    assert.equal(L.takeReclaim(lock), false, "a third sees it fresh and waits");
  } finally {
    L.setHooks({});
  }
});

test("two processes taking over the same abandoned reclaim directory: exactly one holds it", async () => {
  const { lock } = abandoned();
  const at = Date.now() + 700;
  const src = `const { _lockInternals: L } = await import(${JSON.stringify(LOCK_MODULE)});
while (Date.now() < ${at}) {}
process.stdout.write(L.takeReclaim(${JSON.stringify(lock)}) ? "1" : "0");`;
  const one = () =>
    new Promise((resolve, reject) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", src], { windowsHide: true });
      let out = "";
      c.stdout.on("data", (d) => {
        out += d;
      });
      c.on("error", reject);
      c.on("exit", () => resolve(out));
    });
  const got = await Promise.all([one(), one()]);
  assert.deepEqual(got.sort(), ["0", "1"], `one holder: ${JSON.stringify(got)}`);
});
