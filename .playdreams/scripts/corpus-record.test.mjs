import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  corpusVerdict,
  isPopulated,
  recallLines,
  recordProblems,
  sectionRecall,
  undeclaredSections,
} from "./corpus-record.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "corpus-record.mjs");

// THE BAD CORPUS, in the shape a real run actually left it: nine structured sections per source
// page, ONE selector, and a derived view written from that one section while the other eight were
// parsed and thrown away. Reproduced small — the ratio is the finding, not the size.
const SECTIONS = [
  "intro",
  "layout",
  "goal",
  "opening",
  "hazard",
  "mechanics",
  "steps",
  "mistakes",
  "tips",
];

/** `reached` sections populated on every record; the rest empty, as the one-selector run left them. */
function corpus(n, reached) {
  return Array.from({ length: n }, (_, i) => {
    const rec = { id: i + 1 };
    for (const s of SECTIONS) rec[s] = reached.includes(s) ? `${s} text for ${i + 1}` : "";
    return rec;
  });
}

const derivedFrom = (records, fields) =>
  records.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));

test("isPopulated treats empty string / array / object as a MISS, not a hit", () => {
  for (const v of ["", "   ", [], {}, null, undefined]) assert.equal(isPopulated(v), false);
  for (const v of ["x", [1], { a: 1 }, 0, false]) assert.equal(isPopulated(v), true);
});

test("sectionRecall denominates every section against the SAME population", () => {
  const records = corpus(550, ["intro"]);
  const recall = sectionRecall(records, SECTIONS);
  assert.deepEqual(recall.intro, { reached: 550, of: 550 });
  assert.deepEqual(recall.layout, { reached: 0, of: 550 });
  assert.deepEqual(recall.mechanics, { reached: 0, of: 550 });
  assert.equal(Object.keys(recall).length, SECTIONS.length);
});

test("recallLines is the report the extractor prints beside its own output", () => {
  const lines = recallLines(sectionRecall(corpus(550, ["intro", "layout"]), SECTIONS));
  assert.ok(lines.includes("layout: 550/550"));
  assert.ok(lines.includes("mechanics: 0/550"));
  assert.equal(lines.length, SECTIONS.length, "every declared section states its own recall");
});

// FIRES: this is the defect. One selector, eight sections never selected for.
test("FIRES: a declared section that reached ZERO records is a defect, once per section", () => {
  const records = corpus(550, ["intro"]);
  const problems = recordProblems({ records, sections: SECTIONS });
  assert.equal(problems.length, 8, "one refusal per section the selector never matched");
  assert.match(problems[0], /reached 0 of 550 records/);
  assert.match(problems[0], /parsed and thrown away/, "the remedy travels with the refusal");
  assert.equal(
    problems.some((p) => /"intro"/.test(p)),
    false,
    "the one section that did match is not reported",
  );
});

test("PASSES once every declared section is actually extracted — the same corpus, all nine reached", () => {
  const records = corpus(550, SECTIONS);
  assert.deepEqual(recordProblems({ records, sections: SECTIONS }), []);
  const { v, recall } = corpusVerdict({ records, sections: SECTIONS });
  assert.equal(v.status, "pass");
  assert.equal(v.checked, SECTIONS.length);
  assert.equal(v.of, SECTIONS.length, "the pass carries its denominator");
  assert.match(v.detail, /layout: 550\/550/, "the recall report IS the verdict's detail");
  assert.equal(recall.mechanics.reached, 550);
});

// THE OTHER HALF OF THE CONTRACT: the derived view is a PROJECTION of the record, never a
// replacement for it. A narrow derived view over a full record is correct and must stay silent.
test("a NARROW derived view over a full record is not a defect — that is what a projection is", () => {
  const records = corpus(50, SECTIONS);
  const derived = derivedFrom(records, ["intro", "layout"]);
  assert.deepEqual(recordProblems({ records, sections: SECTIONS, derived }), []);
  assert.equal(corpusVerdict({ records, sections: SECTIONS, derived }).v.status, "pass");
});

test("FIRES: a derived view emitted with NO record behind it is the replacement, not a projection", () => {
  const records = corpus(50, SECTIONS);
  const derived = derivedFrom(records, ["intro"]);
  const problems = recordProblems({ records: [], sections: SECTIONS, derived });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no structured record behind it/);
  assert.match(problems[0], /PROJECTION of the record, never a replacement/);
});

test("FIRES: a derived view wider than the record it claims to project", () => {
  const problems = recordProblems({
    records: corpus(3, SECTIONS),
    sections: SECTIONS,
    derived: derivedFrom(corpus(9, SECTIONS), ["intro"]),
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /cannot be wider than what it projects/);
});

test("FIRES: a derived field backed by no record field at all", () => {
  const records = corpus(4, SECTIONS);
  const derived = records.map((r) => ({ intro: r.intro, difficulty_site: "hard" }));
  const problems = recordProblems({ records, sections: SECTIONS, derived });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"difficulty_site" that appears in no record/);
});

test("an UNDECLARED but populated section is reported, never treated as a defect", () => {
  // This is the recovered material the whole contract exists to preserve: a label the page carried
  // that nobody declared. Reporting it is how it gets promoted instead of re-discovered by accident.
  const records = corpus(6, SECTIONS).map((r) => ({ ...r, "Danger Zone": "unexpected dt label" }));
  assert.deepEqual(undeclaredSections(records, SECTIONS), ["Danger Zone", "id"]);
  assert.deepEqual(recordProblems({ records, sections: SECTIONS }), []);
  // ...and a derived view MAY carry it, because the record does.
  assert.deepEqual(
    recordProblems({
      records,
      sections: SECTIONS,
      derived: records.map((r) => ({ "Danger Zone": r["Danger Zone"] })),
    }),
    [],
  );
});

test("no declared sections, and an empty corpus, are UNVERIFIABLE — never a pass", () => {
  const none = corpusVerdict({ records: corpus(10, SECTIONS), sections: [] });
  assert.equal(none.v.status, "unverifiable");
  assert.match(none.v.reason, /declared no sections/);
  const empty = corpusVerdict({ records: [], sections: SECTIONS });
  assert.equal(empty.v.status, "unverifiable");
  assert.match(empty.v.reason, /0\/0/);
  assert.equal(empty.v.checked, 0);
});

test("the CLI reports recall on the same line as its verdict, and exits nonzero on the defect", () => {
  const dir = makeTempDir("corpus-record-");
  const recordsPath = path.join(dir, "records.json");
  writeFileSync(recordsPath, JSON.stringify(corpus(550, ["intro"])));
  const run = (args) => {
    try {
      return {
        code: 0,
        out: execFileSync(process.execPath, [CLI, ...args], {
          windowsHide: true,
          encoding: "utf8",
        }),
      };
    } catch (e) {
      return { code: e.status, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
    }
  };
  const bad = run([recordsPath ? "--records" : "", recordsPath, "--sections", SECTIONS.join(",")]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /layout: 0\/550/);
  assert.match(bad.out, /FAIL: 9 of 9 declared section\(s\)/);

  writeFileSync(recordsPath, JSON.stringify(corpus(550, SECTIONS)));
  const good = run(["--records", recordsPath, "--sections", SECTIONS.join(",")]);
  assert.equal(good.code, 0);
  assert.match(good.out, /mechanics: 550\/550/);
  assert.match(good.out, /PASS: 9 of 9 declared section\(s\)/);
});
