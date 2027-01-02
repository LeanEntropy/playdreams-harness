import assert from "node:assert/strict";
import { test } from "node:test";
import {
  absent,
  EXIT,
  line,
  MARK,
  merge,
  nonEmpty,
  report,
  unverifiable,
  VerdictError,
  verdict,
} from "./verdict.mjs";

// The four invariants are the whole point of the module: they must THROW, not coerce. A test that
// only checked the happy path would prove the shape and not the refusal.

test("EXIT is the promoted contract — 0/1/2 from conformance-run, 3 from reference-measurements", () => {
  assert.deepEqual({ ...EXIT }, { pass: 0, fail: 1, unverifiable: 2, absent: 3 });
  assert.notEqual(EXIT.absent, EXIT.unverifiable, "the two empty states never share a code");
});

test("MARK gives unverifiable its OWN glyph — not [V], which re-creates the family", () => {
  assert.equal(MARK.pass, "[V]");
  assert.equal(MARK.fail, "[X]");
  assert.notEqual(MARK.unverifiable, MARK.pass);
  assert.notEqual(MARK.unverifiable, MARK.fail);
  assert.notEqual(MARK.absent, MARK.pass);
});

test("INVARIANT 1: a pass over ZERO subjects throws — it does not become a pass", () => {
  assert.throws(
    () => verdict({ status: "pass", checked: 0, of: 0, unit: "budget(s)" }),
    VerdictError,
  );
  assert.throws(
    () => verdict({ status: "pass", checked: 0, of: 5, unit: "budget(s)" }),
    /a pass over ZERO subjects is unverifiable/,
  );
  // The states actually available to the caller are both constructible.
  assert.equal(
    unverifiable("no budgets declared", { of: 0, unit: "budget(s)" }).status,
    "unverifiable",
  );
  assert.equal(verdict({ status: "fail", checked: 0, of: 0, unit: "budget(s)" }).status, "fail");
});

test("INVARIANT 2: a pass with no denominator throws — no census, no pass", () => {
  assert.throws(
    () => verdict({ status: "pass", checked: 3, of: null, unit: "screen(s)" }),
    /must carry its denominator/,
  );
  // fail may omit it: a hard error has no population.
  assert.equal(verdict({ status: "fail", checked: 0, of: null, reason: "crashed" }).of, null);
});

test("INVARIANT 3: checked > of throws — the instrument counted more than exists", () => {
  assert.throws(
    () => verdict({ status: "pass", checked: 9, of: 4, unit: "item(s)" }),
    /exceeds of/,
  );
  assert.throws(
    () => verdict({ status: "fail", checked: 9, of: 4, unit: "item(s)" }),
    /exceeds of/,
  );
});

test("INVARIANT 4: unverifiable and absent without a reason throw — the third state is not silence", () => {
  assert.throws(() => verdict({ status: "unverifiable", of: 0 }), /requires a non-empty reason/);
  assert.throws(
    () => verdict({ status: "unverifiable", of: 0, reason: "   " }),
    /non-empty reason/,
  );
  assert.throws(() => verdict({ status: "absent", of: 0 }), /requires a non-empty reason/);
});

test("a bad status, a negative count or a non-integer count is refused", () => {
  assert.throws(() => verdict({ status: "ok", checked: 1, of: 1 }), /status must be one of/);
  assert.throws(() => verdict({ status: "pass", checked: -1, of: 1 }), /non-negative integer/);
  assert.throws(() => verdict({ status: "pass", checked: 1.5, of: 2 }), /non-negative integer/);
  assert.throws(() => verdict({ status: "pass", checked: 1, of: "many" }), /of must be/);
});

test("nonEmpty is the one-liner for the discovery-broke case, and stays out of the way otherwise", () => {
  assert.equal(nonEmpty(3, "screen(s)"), null);
  const v = nonEmpty(0, "screen(s)");
  assert.equal(v.status, "unverifiable");
  assert.equal(v.of, 0);
  assert.match(v.reason, /has examined nothing/);
  assert.match(nonEmpty(0, "x", "the registry is missing").reason, /registry is missing/);
});

test("line() pins the verdict-line shape, and the two integers survive every status", () => {
  assert.equal(
    line(
      "gdd-provenance",
      verdict({
        status: "pass",
        checked: 41,
        of: 41,
        unit: "mechanics claim(s) tagged",
        detail: "across 6 section(s)",
      }),
    ),
    "[gdd-provenance] [V] PASS: 41 of 41 mechanics claim(s) tagged — across 6 section(s)",
  );
  assert.equal(
    line(
      "run-perf",
      unverifiable("no `perf` block in .playdreams/config.json", {
        of: 5,
        unit: "budget(s) asserted",
      }),
    ),
    "[run-perf] [?] UNVERIFIABLE: 0 of 5 budget(s) asserted — no `perf` block in .playdreams/config.json",
  );
  // An unknown denominator prints the word, it does not vanish: a verdict without one is not a verdict.
  assert.match(
    line("x", unverifiable("could not look", { unit: "thing(s)" })),
    /0 of unknown thing\(s\)/,
  );
  // A hard error with no population omits the numbers entirely.
  assert.equal(
    line("x", verdict({ status: "fail", reason: "spawn failed" })),
    "[x] [X] FAIL: — spawn failed",
  );
});

test("report() prints a pass to stdout and everything else to stderr, and returns the exit code", () => {
  const io = { out: [], err: [], log: (s) => io.out.push(s), error: (s) => io.err.push(s) };
  assert.equal(
    report("t", verdict({ status: "pass", checked: 2, of: 2, unit: "x" }), io),
    EXIT.pass,
  );
  assert.equal(report("t", unverifiable("nope", { of: 0, unit: "x" }), io), EXIT.unverifiable);
  assert.equal(report("t", absent("gone", { of: 0, unit: "x" }), io), EXIT.absent);
  assert.equal(
    report("t", verdict({ status: "fail", checked: 1, of: 2, unit: "x" }), io),
    EXIT.fail,
  );
  assert.equal(io.out.length, 1, "only the pass goes to stdout");
  assert.equal(io.err.length, 3);
});

test("merge NEVER collapses a non-pass into a pass, in either direction", () => {
  const p = (n) => verdict({ status: "pass", checked: n, of: n, unit: "x" });
  const u = unverifiable("could not look", { of: 4, unit: "x" });
  const f = verdict({ status: "fail", checked: 1, of: 2, unit: "x" });
  assert.equal(merge([p(2), p(3)], { unit: "x" }).status, "pass");
  assert.equal(merge([p(2), u], { unit: "x" }).status, "unverifiable");
  assert.equal(merge([u, p(2)], { unit: "x" }).status, "unverifiable");
  assert.equal(merge([p(2), u, f], { unit: "x" }).status, "fail", "fail outranks unverifiable");
  assert.equal(merge([p(2), absent("gone", { of: 1, unit: "x" })], { unit: "x" }).status, "absent");
  assert.equal(
    merge([absent("gone", { of: 1, unit: "x" }), f], { unit: "x" }).status,
    "fail",
    "fail outranks absent",
  );
});

test("merge sums the census, and an empty merge is unverifiable rather than a clean sweep", () => {
  const m = merge(
    [
      verdict({ status: "pass", checked: 2, of: 3, unit: "x" }),
      verdict({ status: "pass", checked: 4, of: 4, unit: "x" }),
    ],
    { unit: "x" },
  );
  assert.equal(m.checked, 6);
  assert.equal(m.of, 7);
  const empty = merge([], { unit: "x" });
  assert.equal(empty.status, "unverifiable", "combining NOTHING is not a pass");
  assert.match(empty.reason, /NO sub-verdicts/);
});

test("NEGATIVE: the module refuses to guess which empty state a caller is in", () => {
  // "nothing to check" and "nothing was checkable" both produce 0 of 0, and only the caller knows
  // which. Both legal answers are reachable; the vacuous pass between them is not.
  assert.throws(() => verdict({ status: "pass", checked: 0, of: 0, unit: "clip(s)" }));
  assert.equal(
    verdict({
      status: "fail",
      checked: 0,
      of: 0,
      unit: "clip(s)",
      reason: "a citation did not resolve",
    }).status,
    "fail",
  );
  assert.equal(
    unverifiable("nothing cites the registry", { of: 0, unit: "clip(s)" }).status,
    "unverifiable",
  );
});

test("a verdict is frozen — a caller cannot downgrade it to a pass after the fact", () => {
  const v = unverifiable("nope", { of: 1, unit: "x" });
  assert.throws(() => {
    v.status = "pass";
  }, TypeError);
});
