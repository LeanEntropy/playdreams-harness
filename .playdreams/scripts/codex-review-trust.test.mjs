// Trust boundaries of the review lifecycle (codex integration plan §2.9): the user-wide lock, not
// a run directory's meta.json, decides which pid may be killed and which lock may be released; and
// a --run id can never name another path. Uses the node stub of codex-review-stub.mjs; no codex.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runDirFor, untrustedRunDir } from "./codex-review-inputs.mjs";
import { C, H, lockFile, repo, run } from "./codex-review-stub.mjs";
import { isAlive, processStartTime } from "./lib/codex-proc.mjs";

test("a meta.json whose pid or start time disagrees with the lock is never killed and never releases", async () => {
  const { root } = repo();
  const lock = lockFile();
  const { r, dir } = run("hang", { root, lock });
  assert.equal(r.status, "launched", r.reason);
  const decoy = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    windowsHide: true,
    stdio: "ignore",
  });
  try {
    const metaPath = join(dir, "meta.json");
    const real = readFileSync(metaPath, "utf8");
    const planted = {
      ...JSON.parse(real),
      pid: decoy.pid,
      processStartTime: processStartTime(decoy.pid),
      deadlineAt: 1,
    };
    writeFileSync(metaPath, JSON.stringify(planted));
    const c = C(dir);
    assert.match(c.errors.join("\n"), /does not vouch for pid/);
    const h = H(dir); // past the planted deadline: still no kill
    assert.match(h.warnings.join("\n"), /does not vouch/);
    assert.equal(h.outcome, null);
    assert.ok(isAlive(decoy.pid), "the decoy was not killed");
    // A start time that disagrees: the run reads as gone, but the lock is NOT released.
    writeFileSync(metaPath, JSON.stringify({ ...JSON.parse(real), processStartTime: "win:0" }));
    assert.equal(H(dir).lock, "not-ours");
    assert.ok(existsSync(lock), "the lock survives a meta.json it does not vouch for");
    assert.ok(isAlive(r.pid));
    writeFileSync(metaPath, real);
    assert.equal(C(dir).lock, "released");
  } finally {
    decoy.kill();
  }
});

test("--run ids cannot name another path; untrusted POSIX run dirs are refused", () => {
  for (const bad of ["../x", "a/b", "a\\b", "..", "", ".hidden", "x".repeat(200)])
    assert.throws(() => runDirFor(bad, "/base"), /invalid --run id/, JSON.stringify(bad));
  assert.equal(
    runDirFor("plan-2026-11-06T17-32-33-429Z-90a938", "/base").replaceAll("\\", "/"),
    "/base/plan-2026-11-06T17-32-33-429Z-90a938",
  );
  const stat = (mode, uid) => () => ({ mode, uid });
  assert.equal(untrustedRunDir("/r", { platform: "linux", uid: 5, stat: stat(0o40700, 5) }), null);
  assert.match(
    untrustedRunDir("/r", { platform: "linux", uid: 5, stat: stat(0o40700, 6) }),
    /owned by uid 6/,
  );
  assert.match(
    untrustedRunDir("/r", { platform: "linux", uid: 5, stat: stat(0o40777, 5) }),
    /world-writable/,
  );
  assert.equal(untrustedRunDir("/r", { platform: "win32" }), null);
});
