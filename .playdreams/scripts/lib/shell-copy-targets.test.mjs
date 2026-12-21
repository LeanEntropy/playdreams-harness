// shell-copy-targets: bounded work on words both PowerShell and GNU accept (security review 14.4).
import assert from "node:assert/strict";
import { test } from "node:test";
import { expandBraces } from "./shell-brace-globs.mjs";
import { copyTargets } from "./shell-copy-targets.mjs";
import { shellWriteTargets } from "./shell-write-targets.mjs";

// Best of three: the work bound is the claim, not a loaded box's scheduling noise.
function timed(fn) {
  const runs = [0, 1, 2].map(() => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
  });
  return Math.min(...runs);
}

test("review 14.4: many ambiguous options parse in linear work, well under 50 ms", () => {
  for (const n of [18, 100, 500]) {
    let pushes = 0;
    let lands = 0;
    const w = [...Array(n).fill("-pa"), "a", "b"];
    copyTargets(
      w,
      false,
      (...p) => (pushes += p.length),
      "cp",
      () => lands++,
    );
    assert.ok(pushes <= 8, `${n} words pushed ${pushes} targets`); // two readings, not 2^n
    assert.ok(lands <= 4 * n, `${n} words landed ${lands} times`); // linear calls
    const ms = timed(() =>
      copyTargets(
        w,
        false,
        () => {},
        "cp",
        () => {},
      ),
    );
    assert.ok(ms < 50, `${n} ambiguous words took ${ms.toFixed(1)} ms`);
  }
  const cmd = `cp ${"-pa ".repeat(200)}a .playdreams/x`;
  const ms = timed(() => shellWriteTargets(cmd));
  assert.ok(ms < 50, `the full collector took ${ms.toFixed(1)} ms`);
  const r = shellWriteTargets(cmd);
  assert.equal(r.uncertain, true);
  assert.ok(r.targets.includes(".playdreams/x/a"));
});

test("both whole-command readings are still taken", () => {
  const seen = [];
  copyTargets(["-pa", "-pat", "D", "x", "y"], false, (...p) => seen.push(...p), "cp");
  assert.ok(seen.includes("D"), "GNU: -p -a -t D"); // the GNU reading names D the target dir
  assert.ok(seen.includes("y"), "PowerShell: -Path x, y the destination");
});

test("expandBraces: lists, nested lists and ranges, as bash expands them before globbing", () => {
  const set = (p) => new Set(expandBraces(p));
  assert.deepEqual(set("a/{b,c}.js"), new Set(["a/b.js", "a/c.js"]));
  assert.deepEqual(set("a/{b,c{d,e}}.js"), new Set(["a/b.js", "a/cd.js", "a/ce.js"]));
  assert.deepEqual(set("x{1..3}"), new Set(["x1", "x2", "x3"]));
  assert.deepEqual(
    set("{.,}playdreams/config.json"),
    new Set([".playdreams/config.json", "playdreams/config.json"]),
  );
  const variable = `a/{b}/$${"{x}"}/c`; // a `${x}` variable and a one-word group stay as written
  assert.deepEqual(set(variable), new Set([variable]));
  assert.equal(expandBraces("{a,$x}"), null); // a variable inside a list: not modelled
  assert.equal(expandBraces("x{1..1000}"), null); // past the bound
});
