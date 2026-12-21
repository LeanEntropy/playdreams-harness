import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  foldReplies,
  prioritize,
  replyFindings,
  synthesize,
  verifyFindings,
} from "./lib/playtest-synthesis-core.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { renderFixList, run } from "./playtest-synthesis.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROUND = JSON.parse(
  readFileSync(join(HERE, "playtest-synthesis.fixture.json"), "utf8"),
);

/** Lay the fixture round out as a project's exported files under a fresh temp root. */
function materialise(round = ROUND) {
  const root = makeTempDir("pd-playtest-");
  const comp = join(root, ".playdreams", "var", "companion");
  mkdirSync(join(comp, "sessions"), { recursive: true });
  for (const s of round.sessions)
    writeFileSync(join(comp, "sessions", `${s.id}.session.json`), JSON.stringify(s));
  writeFileSync(
    join(comp, "replies.events"),
    `${round.replies.map((r) => JSON.stringify(r)).join("\n")}\nnot json\n`,
  );
  const state = join(root, ".playdreams", "var", "state");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, ["feature", "verify.json"].join("-")), JSON.stringify(round.verify));
  return root;
}

test("foldReplies: an amendment replaces its root, a withdrawal drops the chain", () => {
  const rows = foldReplies(ROUND.replies);
  const ids = rows.map((r) => r.id);
  assert.ok(ids.includes("r6b") && !ids.includes("r6"), "the amendment wins");
  assert.ok(!ids.includes("r11") && !ids.includes("r11w"), "withdrawn chain is gone");
  assert.equal(rows.length, ROUND.replies.length - 3);
});

test("replyFindings: categories, severity, signals and question totals", () => {
  const s = ROUND.sessions.filter((x) => x.mode === "playtest");
  const { findings, totals } = replyFindings(s, foldReplies(ROUND.replies));
  assert.equal(totals["hopper-playtest/impression"], 3, "ask rows and other sessions excluded");
  const stuck = findings.find((f) => /stuck in the wall/.test(f.text));
  assert.equal(stuck.severity, "critical");
  assert.equal(stuck.category, "bug");
  const low = findings.find((f) => f.kind === "score");
  assert.equal(low.text, "How fun, 1-5? scored 2/5");
  assert.ok(findings.some((f) => f.kind === "positive" && f.signals.includes("discovery")));
  const no = findings.find((f) => f.kind === "pick");
  assert.equal(no.severity, "major");
  assert.equal(no.category, "content");
});

test("verifyFindings: smoke errors and a stalled frame are P0 facts; Jen's rejection is major", () => {
  const f = verifyFindings(ROUND.verify);
  assert.ok(f.every((x) => x.fact));
  assert.ok(f.some((x) => x.source === "smoke" && /mobile: 1 runtime error/.test(x.text)));
  assert.ok(f.some((x) => /22 fps/.test(x.text) && x.severity === "major"));
  assert.ok(f.some((x) => x.source === "art" && x.severity === "major"));
  assert.equal(
    verifyFindings({ smoke: { ok: true, details: {} }, tests: { ok: true } }).length,
    0,
    "a clean record yields nothing",
  );
  const blank = verifyFindings({ capture: { pixel: { ok: false, reason: "uniform" } } });
  assert.equal(blank[0].severity, "critical");
});

test("prioritize: pattern thresholds follow the method (1 note, 3+ investigate, 50%+ priority)", () => {
  const mk = (n, of, severity = "minor") => {
    const findings = Array.from({ length: n }, (_, i) => ({
      kind: "reply",
      session: "s",
      question: "q",
      category: "polish",
      severity,
      text: `t${i}`,
      signals: [],
    }));
    return prioritize(findings, { "s/q": of }).fixes[0];
  };
  assert.deepEqual([mk(1, 10).pattern, mk(1, 10).priority], ["note", "P3"]);
  assert.deepEqual([mk(3, 10).pattern, mk(3, 10).priority], ["investigate", "P2"]);
  assert.deepEqual([mk(2, 4).pattern, mk(2, 4).priority], ["priority", "P1"]);
  assert.equal(mk(1, 10, "critical").priority, "P0");
});

test("synthesize over the fixture round: P0 first, floaty jump grouped as one feel issue", () => {
  const r = synthesize(ROUND);
  assert.deepEqual(r.sessions, ["hopper-playtest"], "visual-choice sessions are not playtests");
  assert.equal(r.fixes[0].priority, "P0");
  const feel = r.fixes.find((f) => f.category === "feel" && f.area.includes("moment"));
  assert.equal(feel.mentions, 2);
  assert.equal(feel.pattern, "priority");
  assert.equal(feel.basis, "fact + opinion");
  const art = r.fixes.find((f) => f.area === "art");
  assert.equal(art.owner, "jen");
  assert.ok(r.positives.length >= 2);
});

test("renderFixList: the BMAD report shape with a recommendations table", () => {
  const md = renderFixList(synthesize(ROUND), { date: "2026-11-30" });
  assert.match(md, /^# Playtest fix list \(2026-11-30\)/);
  assert.match(md, /\| Priority \| Severity \| Category \|/);
  assert.match(md, /\| P0 \| critical \| bug \| smoke \|/);
  assert.match(md, /## What worked/);
  assert.match(md, /## Next steps/);
});

test("run: the fixture round's exported files produce a fix list on disk", () => {
  const root = materialise();
  const r = run({ root });
  assert.equal(r.verdict.status, "pass");
  assert.equal(r.verdict.checked, 3);
  const md = readFileSync(r.out, "utf8");
  assert.match(md, /Sessions: hopper-playtest/);
  assert.ok(r.result.fixes.length >= 6, `got ${r.result.fixes.length} fixes`);
});

test("run: --session narrows, no inputs is absent, no playtest and no verify is unverifiable", () => {
  const root = materialise();
  assert.equal(run({ root, only: ["nope"] }).verdict.status, "pass", "verify still read");
  assert.equal(run({ root: makeTempDir("pd-playtest-empty-") }).verdict.status, "absent");
  const bare = makeTempDir("pd-playtest-bare-");
  mkdirSync(join(bare, ".playdreams", "var", "companion"), { recursive: true });
  writeFileSync(join(bare, ".playdreams", "var", "companion", "replies.events"), "");
  assert.equal(run({ root: bare }).verdict.status, "unverifiable");
});

test("CLI: --json prints the result, exit 0; an empty project exits 3", () => {
  const root = materialise();
  const cli = join(HERE, "playtest-synthesis.mjs");
  const ok = spawnSync(process.execPath, [cli, "--root", root, "--json"], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(ok.status, 0, ok.stderr);
  const json = JSON.parse(ok.stdout.slice(0, ok.stdout.lastIndexOf("}") + 1));
  assert.equal(json.sessions[0], "hopper-playtest");
  const none = spawnSync(process.execPath, [cli, "--root", makeTempDir("pd-playtest-none-")], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(none.status, 3, none.stderr);
});
