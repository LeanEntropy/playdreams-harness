// The Gallery header's art-scan note (plan 2026-11-20 R1): numbers while it runs, the reason when
// it cannot go on, nothing once complete; slow polls keep it current and a finished scan never
// comes back as "Scanning".
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWatcher, scanStatusText } from "./sprite-studio-assets/gallery-versions.js";

const progress = (dirsDone, dirsKnown, filesDone = 0, filesKnown = 0) => ({
  dirsDone,
  dirsKnown,
  filesDone,
  filesKnown,
});

test("the status text for running, stalled, error and complete", () => {
  assert.equal(
    scanStatusText({ complete: false, progress: progress(12, 592) }),
    "Scanning art · 12/592 folders",
  );
  assert.equal(
    scanStatusText({ complete: false, progress: progress(592, 592, 40, 8000) }),
    "Scanning art · 592/592 folders · 40/8000 files",
  );
  const reason = "another Art Studio or tool is scanning this project";
  assert.equal(
    scanStatusText({ complete: false, stalled: true, error: "LOCK_BUSY", reason }),
    `Scan paused: ${reason}`,
  );
  assert.equal(
    scanStatusText({ complete: false, error: "EACCES", reason: "the folder cannot be written" }),
    "Scan paused: the folder cannot be written",
  );
  const bare = scanStatusText({ complete: false, error: "WEIRD" });
  assert.match(bare, /^Scan paused: /);
  assert.doesNotMatch(bare, /WEIRD/, "never a raw code");
  assert.equal(scanStatusText({ complete: true, progress: progress(5, 5, 9, 9) }), "");
  assert.equal(scanStatusText(null), "");
});

/** A watcher on scripted facets answers; `step()` runs the next scheduled poll. */
function scripted(answers, opts = {}) {
  const statuses = [];
  let i = 0;
  const w = createWatcher({
    fetchFacets: async () => answers[Math.min(i++, answers.length - 1)],
    onStatus: (s) => statuses.push(s),
    onChange: () => {},
    fastMs: 1,
    slowMs: 1,
    ...opts,
  });
  return { w, statuses };
}
const until = async (pred) => {
  for (let n = 0; n < 200 && !pred(); n++) await new Promise((r) => setTimeout(r, 2));
};
const facets = (scan) => ({ registryRev: 1, scan, index: { available: false } });

test("complete clears the note on the next poll, and a later generation never re-shows it", async () => {
  const running = facets({ complete: false, progress: progress(3, 10) });
  const { w, statuses } = scripted([
    facets({ complete: false, progress: progress(7, 10) }),
    facets({ complete: true, progress: progress(10, 10) }),
    facets({ complete: false, progress: progress(1, 10) }), // the next generation re-verifies
  ]);
  w.start(running);
  assert.equal(statuses[0], "Scanning art · 3/10 folders");
  await until(() => statuses.length >= 4);
  w.stop();
  assert.deepEqual(statuses.slice(0, 4), [
    "Scanning art · 3/10 folders",
    "Scanning art · 7/10 folders",
    "",
    "",
  ]);
  // A reload after the scan finished does not bring "Scanning" back.
  w.start(running);
  w.stop();
  assert.equal(statuses.at(-1), "");
});

test("slow polls keep the status current after the fast polls run out", async () => {
  const { w, statuses } = scripted(
    [
      facets({ complete: false, progress: progress(4, 900) }),
      facets({ complete: false, progress: progress(5, 900) }),
      facets({ complete: false, stalled: true, reason: "the disk is full" }),
    ],
    { maxFast: 0 },
  );
  w.start(facets({ complete: false, progress: progress(1, 900) }));
  await until(() => statuses.length >= 4);
  w.stop();
  assert.deepEqual(statuses.slice(0, 4), [
    "Scanning art · 1/900 folders",
    "Scanning art · 4/900 folders",
    "Scanning art · 5/900 folders",
    "Scan paused: the disk is full",
  ]);
});

test("a failed facets poll keeps the last status instead of clearing it", async () => {
  let n = 0;
  const statuses = [];
  const w = createWatcher({
    fetchFacets: async () => {
      n += 1;
      throw new Error("offline");
    },
    onStatus: (s) => statuses.push(s),
    onChange: () => {},
    fastMs: 1,
    slowMs: 1,
  });
  w.start(facets({ complete: false, progress: progress(2, 8) }));
  await until(() => n >= 3);
  w.stop();
  assert.deepEqual(statuses, ["Scanning art · 2/8 folders"]);
});
