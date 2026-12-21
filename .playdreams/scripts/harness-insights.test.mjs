// @policy-exempt: unit and CLI tests of harness-insights
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import {
  appendInsight,
  archiveLines,
  CATEGORIES,
  compactInsights,
  exportSource,
  fingerprintInsight,
  makeInsight,
  mergeInsightLines,
  normalizeInsightText,
  readHarnessVersion,
  reportInsights,
} from "./harness-insights.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS, HARNESS_INSIGHTS_PROCESSED, repoRoot } from "./paths.mjs";

test("makeInsight validates category, observation, severity", () => {
  const i = makeInsight({
    category: "assumption",
    observation: "root != unity root",
    suggestion: "add unityProjectDir",
    severity: "major",
    project: "demo",
    now: () => "T",
  });
  assert.deepEqual(i, {
    ts: "T",
    project: "demo",
    harnessVersion: "",
    category: "assumption",
    observation: "root != unity root",
    suggestion: "add unityProjectDir",
    severity: "major",
    scope: "any-project",
  });
  assert.throws(() => makeInsight({ category: "nope", observation: "x" }), /unknown category/);
  assert.throws(() => makeInsight({ category: "gotcha" }), /observation is required/);
  assert.throws(
    () => makeInsight({ category: "gotcha", observation: "x", severity: "huge" }),
    /severity/,
  );
});

test("appendInsight writes one jsonl line under tracking/", () => {
  const writes = {};
  const fsLike = {
    mkdirSync: () => {},
    appendFileSync: (p, data) => {
      writes[p.replaceAll("\\", "/")] = (writes[p.replaceAll("\\", "/")] || "") + data;
    },
  };
  appendInsight(
    { category: "friction", observation: "deviated", now: () => "T" },
    { fsLike, root: "." },
  );
  const key = Object.keys(writes).find((k) => k.endsWith("tracking/harness-insights.jsonl"));
  assert.ok(key, "wrote to tracking/harness-insights.jsonl");
  assert.equal(JSON.parse(writes[key].trim()).observation, "deviated");
});

test("reportInsights groups by category and skips junk", () => {
  const text = [
    JSON.stringify({ category: "gotcha", observation: "a", severity: "info" }),
    "not json",
    JSON.stringify({ category: "gotcha", observation: "b", severity: "minor" }),
    JSON.stringify({ category: "mcp-reliability", observation: "c", severity: "major" }),
  ].join("\n");
  const by = reportInsights(text);
  assert.equal(by.gotcha.length, 2);
  assert.equal(by["mcp-reliability"].length, 1);
});

test("mergeInsightLines appends only new lines (harvest dedup)", () => {
  const a = JSON.stringify({ ts: "1", category: "gotcha", observation: "x" });
  const b = JSON.stringify({ ts: "2", category: "friction", observation: "y" });
  const r = mergeInsightLines(a + "\n", a + "\n" + b + "\n");
  assert.equal(r.added, 1);
  assert.match(r.text, /"observation":"y"/);
  assert.equal(r.text.trim().split("\n").length, 2);
});

test("archiveLines moves active lines into a deduped archive and clears active", () => {
  const a = JSON.stringify({ ts: "1", category: "gotcha", observation: "x" });
  const b = JSON.stringify({ ts: "2", category: "friction", observation: "y" });
  // a already archived; active has a + b -> only b is new, active clears.
  const r = archiveLines(a + "\n" + b + "\n", a + "\n");
  assert.equal(r.movedCount, 2);
  assert.equal(r.addedCount, 1);
  assert.equal(r.activeText, "");
  assert.equal(r.archiveText.trim().split("\n").length, 2, "archive holds a + b, deduped");
  assert.match(r.archiveText, /"observation":"y"/);
});

test("archiveLines on an empty active log is a no-op", () => {
  const r = archiveLines("", "");
  assert.equal(r.movedCount, 0);
  assert.equal(r.archiveText, "");
  assert.equal(r.activeText, "");
});

test("normalizeInsightText collapses case/whitespace/punctuation", () => {
  const a = normalizeInsightText("gotcha", "Engine  gate FIRED!");
  const b = normalizeInsightText("gotcha", "engine gate fired");
  assert.equal(a, b);
  assert.equal(a, "gotcha engine gate fired");
});

test("fingerprintInsight is stable across whitespace/case/punctuation, differs on content", () => {
  const f1 = fingerprintInsight("gotcha", "The  Engine-gate fired.");
  const f2 = fingerprintInsight("gotcha", "the engine gate fired");
  const f3 = fingerprintInsight("gotcha", "a different observation");
  assert.equal(f1, f2);
  assert.notEqual(f1, f3);
  assert.match(f1, /^[0-9a-f]{40}$/); // sha1 hex
});

test("appendInsight skips a duplicate fingerprint (active or processed)", () => {
  const files = {};
  const norm = (p) => p.replaceAll("\\", "/");
  const fsLike = {
    mkdirSync: () => {},
    existsSync: (p) => norm(p) in files,
    readFileSync: (p) => files[norm(p)] ?? "",
    appendFileSync: (p, d) => {
      files[norm(p)] = (files[norm(p)] || "") + d;
    },
  };
  const first = appendInsight(
    { category: "friction", observation: "Deviated from the flow!", now: () => "T" },
    { fsLike, root: "." },
  );
  assert.ok(first.fingerprint, "first write carries a fingerprint");
  assert.notEqual(first.skipped, true);
  // same observation, different case/punctuation/whitespace -> skipped
  const dup = appendInsight(
    { category: "friction", observation: "deviated  from the flow", now: () => "T" },
    { fsLike, root: "." },
  );
  assert.equal(dup.skipped, true);
  assert.equal(dup.fingerprint, first.fingerprint);
  // a genuinely new observation is written
  const fresh = appendInsight(
    { category: "friction", observation: "a brand new thing", now: () => "T" },
    { fsLike, root: "." },
  );
  assert.notEqual(fresh.skipped, true);
});

test("appendInsight dedups against pre-existing lines lacking a fingerprint field", () => {
  const norm = (p) => p.replaceAll("\\", "/");
  // seed the active log with an OLD line that has no fingerprint field
  const files = {
    ".playdreams/var/tracking/harness-insights.jsonl":
      JSON.stringify({
        ts: "0",
        project: "p",
        category: "gotcha",
        observation: "old gotcha",
        suggestion: "",
        severity: "info",
      }) + "\n",
  };
  const fsLike = {
    mkdirSync: () => {},
    existsSync: (p) => norm(p) in files,
    readFileSync: (p) => files[norm(p)] ?? "",
    appendFileSync: (p, d) => {
      files[norm(p)] = (files[norm(p)] || "") + d;
    },
  };
  const dup = appendInsight(
    { category: "gotcha", observation: "OLD  gotcha.", now: () => "T" },
    { fsLike, root: "." },
  );
  assert.equal(dup.skipped, true);
});

test("compactInsights moves sent lines to processed, keeps mid-flight appends, reindexes active", () => {
  const active =
    ["a", "b", "c", "d"].map((o) => JSON.stringify({ observation: o })).join("\n") + "\n";
  // sentCount 2 -> move a,b; keep c,d
  const r = compactInsights(active, "", 2);
  assert.equal(r.activeText.trim().split("\n").length, 2);
  assert.match(r.activeText, /"observation":"c"/);
  assert.match(r.activeText, /"observation":"d"/);
  assert.equal(r.processedText.trim().split("\n").length, 2);
  assert.match(r.processedText, /"observation":"a"/);
});

test("compactInsights guards: sentCount 0 moves nothing; >= length moves all", () => {
  const active = ["a", "b"].map((o) => JSON.stringify({ observation: o })).join("\n") + "\n";
  const none = compactInsights(active, "", 0);
  assert.equal(none.processedText, "");
  assert.equal(none.activeText.trim().split("\n").length, 2);
  const all = compactInsights(active, "", 99);
  assert.equal(all.activeText, "");
  assert.equal(all.processedText.trim().split("\n").length, 2);
});

test("compactInsights dedups moved lines against existing processed", () => {
  const a = JSON.stringify({ observation: "a" });
  const b = JSON.stringify({ observation: "b" });
  // a is already in processed; moving [a,b] adds only b
  const r = compactInsights(a + "\n" + b + "\n", a + "\n", 2);
  assert.equal(r.processedText.trim().split("\n").length, 2);
  assert.equal(r.activeText, "");
});

test("compactInsights ring-buffers processed to the most-recent cap (newest retained)", () => {
  // 501 distinct lines moved in, cap 500 -> 500 kept, the newest retained
  const lines = Array.from({ length: 501 }, (_, i) => JSON.stringify({ observation: `o${i}` }));
  const active = lines.join("\n") + "\n";
  const r = compactInsights(active, "", 501, { cap: 500 });
  const kept = r.processedText.trim().split("\n");
  assert.equal(kept.length, 500);
  assert.match(kept[kept.length - 1], /"observation":"o500"/); // newest retained
  assert.equal(kept[0], JSON.stringify({ observation: "o1" })); // oldest (o0) dropped
});

test("exportSource unions active ∪ processed (compaction-safe harvest), deduped", () => {
  const a = JSON.stringify({ ts: "1", category: "gotcha", observation: "x" });
  const b = JSON.stringify({ ts: "2", category: "friction", observation: "y" });
  const c = JSON.stringify({ ts: "3", category: "assumption", observation: "z" });
  // active has c (mid-flight); processed has a + b (already compacted out by a sync).
  // a full harvest must see all three, with no duplicates if a line is in both.
  const src = exportSource(c + "\n", a + "\n" + b + "\n");
  const lines = src.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.match(src, /"observation":"x"/);
  assert.match(src, /"observation":"y"/);
  assert.match(src, /"observation":"z"/);
});

test("exportSource dedups a line present in both active and processed", () => {
  const a = JSON.stringify({ ts: "1", category: "gotcha", observation: "x" });
  const src = exportSource(a + "\n", a + "\n");
  assert.equal(src.trim().split("\n").length, 1);
});

test("exportSource on empty logs is empty", () => {
  assert.equal(exportSource("", ""), "");
});

test("CATEGORIES is the documented set", () => {
  assert.ok(CATEGORIES.includes("assumption") && CATEGORIES.includes("doc-accuracy"));
});

// Structural anti-drift: the doc's "## Categories" bullets ARE the category list. Prose
// copies of an enum rot silently; this makes a divergence a test failure instead.
test("CATEGORIES matches the _harness-insights.md category bullets", () => {
  const doc = readFileSync(
    nodePath.join(repoRoot(import.meta.url), ".playdreams/agent-extensions/_harness-insights.md"),
    "utf8",
  );
  const section = doc.split(/^## Categories$/m)[1]?.split(/^## /m)[0] ?? "";
  const documented = [...section.matchAll(/^- `([\w-]+)`/gm)].map((m) => m[1]);
  assert.deepEqual(documented, CATEGORIES);
});

// ── I048: every insight carries the harness version it was logged AGAINST ──

test("readHarnessVersion prefers template-manifest.json, falls back to harness-version.json", () => {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({ templateVersion: "1.112.0" }),
    ".playdreams/harness-version.json": JSON.stringify({ version: "1.99.0" }),
  };
  const fsLike = {
    readFileSync: (p) => {
      const key = p.replaceAll("\\", "/").replace(/^\.\//, "");
      if (!(key in files)) throw new Error("ENOENT");
      return files[key];
    },
  };
  assert.equal(readHarnessVersion(".", fsLike), "1.112.0");
  delete files[".playdreams/template-manifest.json"];
  assert.equal(readHarnessVersion(".", fsLike), "1.99.0");
  delete files[".playdreams/harness-version.json"];
  // Unknowable => blank. A guessed version is worse than none: a harvest would trust it.
  assert.equal(readHarnessVersion(".", fsLike), "");
});

test("appendInsight stamps the harness version at write time", () => {
  const writes = {};
  const fsLike = {
    mkdirSync: () => {},
    appendFileSync: (p, data) => {
      writes[p.replaceAll("\\", "/")] = (writes[p.replaceAll("\\", "/")] || "") + data;
    },
    readFileSync: (p) => {
      if (p.replaceAll("\\", "/").endsWith(".playdreams/template-manifest.json"))
        return JSON.stringify({ templateVersion: "1.112.0" });
      throw new Error("ENOENT");
    },
  };
  appendInsight(
    { category: "friction", observation: "stamped", now: () => "T" },
    { fsLike, root: "." },
  );
  const key = Object.keys(writes).find((k) => k.endsWith("tracking/harness-insights.jsonl"));
  assert.equal(JSON.parse(writes[key].trim()).harnessVersion, "1.112.0");
});

test("the version field never disturbs the fingerprint (category+observation only)", () => {
  const a = makeInsight({
    category: "gotcha",
    observation: "x",
    harnessVersion: "1.0.0",
    now: () => "T",
  });
  const b = makeInsight({
    category: "gotcha",
    observation: "x",
    harnessVersion: "9.9.9",
    now: () => "T",
  });
  assert.notEqual(a.harnessVersion, b.harnessVersion);
  assert.equal(
    fingerprintInsight(a.category, a.observation),
    fingerprintInsight(b.category, b.observation),
  );
});

// ── THE QUEUE FOLLOWS THE REPO, NOT THE CWD ────────────────────────────────────────────────────
// REGRESSION: written cwd-relative, an insight logged from a subdirectory (or a linked worktree)
// grew its own `var/tracking/` there and never reached the queue anyone harvests.

const CLI = nodePath.join(repoRoot(import.meta.url), ".playdreams/scripts/harness-insights.mjs");

function runCli(cwd, args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    windowsHide: true,
    cwd,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
}

test("REAL FS: a CLI run from a SUBDIRECTORY writes to the repo-root queue", (t) => {
  const root = makeTempDir("insight-root-");
  const init = spawnSync("git", ["init", "-q"], { windowsHide: true, cwd: root, encoding: "utf8" });
  if (init.status !== 0) return t.skip("git unavailable");
  const sub = nodePath.join(root, "deep", "nested");
  mkdirSync(sub, { recursive: true });

  const r = runCli(sub, ["gotcha", "logged from a subdirectory"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(nodePath.join(root, HARNESS_INSIGHTS)), "the queue is at the repo root");
  assert.ok(
    !existsSync(nodePath.join(sub, HARNESS_INSIGHTS)),
    "and NOT a second queue beside the cwd",
  );
});

test("REAL FS: --root overrides, and a bad --root is a clean exit 2", () => {
  const root = makeTempDir("insight-explicit-");
  const elsewhere = makeTempDir("insight-cwd-");
  const r = runCli(elsewhere, ["--root", root, "gotcha", "logged with an explicit root"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(nodePath.join(root, HARNESS_INSIGHTS), "utf8"), /explicit root/);

  const bad = runCli(elsewhere, ["--root"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--root requires a directory/);
});

test("REAL FS: --note-file keeps $ amounts verbatim and a bad note is a clean exit 2", () => {
  const root = makeTempDir("insight-notefile-");
  const note = nodePath.join(root, "note.txt");
  writeFileSync(note, "art cost $12.50 ($0.04/image)\n---\nlog cost per batch\n");
  const r = runCli(root, ["--root", root, "friction", "--note-file", note, "minor"]);
  assert.equal(r.status, 0, r.stderr);
  const rec = JSON.parse(readFileSync(nodePath.join(root, HARNESS_INSIGHTS), "utf8").trim());
  assert.equal(rec.observation, "art cost $12.50 ($0.04/image)");
  assert.equal(rec.suggestion, "log cost per batch");
  assert.equal(rec.severity, "minor");

  const empty = nodePath.join(root, "empty.txt");
  writeFileSync(empty, "");
  const bad = runCli(root, ["--root", root, "friction", "--note-file", empty]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /note text is empty/);
});

test("runtime is a category, and a FAILURE category: resolved without a fix is refused", () => {
  assert.ok(CATEGORIES.includes("runtime"));
  const ok = makeInsight({ category: "runtime", observation: "the Bash layer unescapes once" });
  assert.equal(ok.category, "runtime");
  assert.throws(
    () => makeInsight({ category: "runtime", observation: "x", resolved: true }),
    /fix is required for a resolved runtime insight/,
  );
});

test("REAL FS: --archive --ids validates an annotated file, and stamps the verdict on the row", () => {
  const root = makeTempDir("insight-archive-");
  const dir = nodePath.join(root, ".playdreams", "var", "tracking");
  mkdirSync(dir, { recursive: true });
  const a = appendInsight({ category: "gotcha", observation: "shipped thing" }, { root });
  const b = appendInsight({ category: "friction", observation: "still open" }, { root });
  const ids = nodePath.join(dir, "h.ids");
  // Unfit: adopted prose with no check -> refused, nothing archived.
  writeFileSync(ids, `${a.fingerprint} adopt form=prose\n`);
  const refused = runCli(root, ["--root", root, "--archive", "--ids", ids]);
  assert.equal(refused.status, 2, refused.stdout);
  assert.match(refused.stderr, /ids line 1: adopt form=prose needs check=/);
  assert.equal(existsSync(nodePath.join(root, HARNESS_INSIGHTS_PROCESSED)), false);
  // Fit: the check exists under the queue root, where its form says.
  mkdirSync(nodePath.join(root, ".playdreams", "scripts"), { recursive: true });
  writeFileSync(nodePath.join(root, ".playdreams", "scripts", "x.test.mjs"), "");
  writeFileSync(
    ids,
    `${a.fingerprint} shipped form=test check=.playdreams/scripts/x.test.mjs ok\n`,
  );
  const done = runCli(root, ["--root", root, "--archive", "--ids", ids]);
  assert.equal(done.status, 0, done.stderr);
  const archived = readFileSync(nodePath.join(root, HARNESS_INSIGHTS_PROCESSED), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(archived.length, 1);
  assert.equal(archived[0].fingerprint, a.fingerprint);
  assert.equal(archived[0].resolution.verdict, "shipped");
  assert.equal(archived[0].resolution.harvest, "h.ids");
  assert.match(readFileSync(nodePath.join(root, HARNESS_INSIGHTS), "utf8"), /still open/);
  assert.equal(b.fingerprint.length, 40);
  // and --report tallies what the archive now carries
  const report = runCli(root, ["--root", root, "--report"]);
  assert.match(report.stdout, /## resolutions \(archived: 1; resolved: 1; unresolved: 0\)/);
  assert.match(report.stdout, /shipped\/test 1/);
});

// THE QUEUE'S IMPORTERS ARE AN ALLOWLIST. The insight queue is the orchestrator's single-written
// file and the one bridge between the lesson channel and the harness; a new module importing its
// path is a new writer or reader of that bridge, which is a reviewed decision, not a convenience.
// (A line-level "write beside the constant" scan proves nothing — writers derive the path on one
// line and write on another — so membership is the contract.)
test("only the allowlisted modules import the insight queue's paths", () => {
  const expected = [
    "harness-insights.mjs", // the writer (appendInsight) and the CLI
    "insight-attachment.mjs", // reads a skill nomination's attachment (read-only, developer side)
    "lesson-promote.mjs", // promotion metadata; writes through appendInsight
    "paths.mjs", // defines them
    "roles-derive.mjs", // the harness lesson route's destination (lesson-routes.mjs LESSON_ROUTES)
    "telemetry-dashboard.mjs", // reads for the dashboard
    "telemetry-streams.mjs", // the insights stream's source file (read-only, for the sync)
    "telemetry-sync.mjs", // ships + compacts the queue
  ];
  const root = repoRoot(import.meta.url);
  const found = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = nodePath.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(p);
        continue;
      }
      if (!e.name.endsWith(".mjs") || e.name.endsWith(".test.mjs")) continue;
      if (/\bHARNESS_INSIGHTS(?:_PROCESSED)?\b/.test(readFileSync(p, "utf8"))) found.push(e.name);
    }
  };
  walk(nodePath.join(root, ".playdreams", "scripts"));
  walk(nodePath.join(root, ".playdreams", "hooks"));
  assert.deepEqual(
    found.sort(),
    expected,
    "a new module touches the insight queue — add it here WITH its reason, or route through appendInsight",
  );
});
