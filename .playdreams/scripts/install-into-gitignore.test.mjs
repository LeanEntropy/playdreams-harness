// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  gitignoreWithHarnessSection,
  HARNESS_GITATTRIBUTES_LINES,
  HARNESS_GITIGNORE_BLOCK,
  HARNESS_GITIGNORE_LINES,
  HARNESS_GITIGNORE_MARKER,
  harnessGitignoreLines,
  install,
  readEngineGitignoreFragment,
  replaceHarnessGitignoreSection,
  stripHarnessGitignoreSection,
  topUpHarnessGitattributes,
  topUpHarnessGitignore,
} from "./install-into.mjs";
import { REPO_ROOT, seedSplitFs } from "./install-into-testkit.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
test("replaceHarnessGitignoreSection refreshes a stale block, preserves user lines", () => {
  const userLines = "Library/\n*.csproj\n";
  // A stale block (old layout) followed by user lines AFTER it.
  const stale =
    userLines +
    "\n" +
    HARNESS_GITIGNORE_MARKER +
    "\n.civi/\ntracking/model-runs.jsonl\n\n# my own stuff\nbuild/\n";
  const out = replaceHarnessGitignoreSection(stale);
  // exactly one marker, the NEW var/ paths present, the OLD ones gone
  assert.equal(out.match(new RegExp(HARNESS_GITIGNORE_MARKER, "g")).length, 1);
  assert.match(out, /\.playdreams\/var\/state\//);
  assert.ok(!/^\.civi\/$/m.test(out), "old .civi/ line removed");
  // user lines (both before and after the old block) survive
  assert.match(out, /Library\//);
  assert.match(out, /# my own stuff/);
  assert.match(out, /build\//);
});

test("replaceHarnessGitignoreSection: missing marker -> append; CRLF + duplicate markers handled", () => {
  // No marker yet -> behaves like append.
  assert.match(replaceHarnessGitignoreSection("Assets/\n"), new RegExp(HARNESS_GITIGNORE_MARKER));
  // CRLF input + a duplicated block -> collapses to a single block.
  const crlf = (
    "x/\r\n" +
    HARNESS_GITIGNORE_MARKER +
    "\r\n.civi/\r\n\r\n" +
    HARNESS_GITIGNORE_MARKER +
    "\r\n.civi/\r\n"
  ).replace(/\n/g, "\n");
  const out = replaceHarnessGitignoreSection(crlf);
  assert.equal(out.match(new RegExp(HARNESS_GITIGNORE_MARKER, "g")).length, 1);
  assert.match(out, /x\//);
});

test("stripHarnessGitignoreSection removes the block entirely (eject path)", () => {
  const withBlock = "Library/\n" + HARNESS_GITIGNORE_BLOCK;
  const stripped = stripHarnessGitignoreSection(withBlock);
  assert.ok(!stripped.includes(HARNESS_GITIGNORE_MARKER));
  assert.match(stripped, /Library\//);
});

test("gitignoreWithHarnessSection is idempotent and appends once", () => {
  const out1 = gitignoreWithHarnessSection("Library/\n*.csproj\n");
  assert.match(out1, /Library\//); // keeps existing
  assert.match(out1, new RegExp(HARNESS_GITIGNORE_MARKER));
  assert.match(out1, /node_modules\//);
  // running again must not duplicate
  const out2 = gitignoreWithHarnessSection(out1);
  assert.equal(out2, out1);
  // empty/absent -> block alone
  assert.match(gitignoreWithHarnessSection(""), new RegExp(HARNESS_GITIGNORE_MARKER));
  assert.match(gitignoreWithHarnessSection(null), /node_modules\//);
});

test("topUpHarnessGitattributes appends only the missing harness lines, once", () => {
  const line = ".playdreams/var/art/registry/events.jsonl merge=union";
  const refs = ".playdreams/var/art/refs/** binary";
  assert.deepEqual([...HARNESS_GITATTRIBUTES_LINES], [line, refs]);
  const own = "*.psd binary";
  const out = topUpHarnessGitattributes(own);
  assert.equal(out, `${own}\n\n${HARNESS_GITIGNORE_MARKER}\n${line}\n${refs}\n`);
  assert.equal(topUpHarnessGitattributes(out), out, "idempotent");
  const half = `${own}\n${line}\n`;
  assert.equal(topUpHarnessGitattributes(half), `${half}\n${HARNESS_GITIGNORE_MARKER}\n${refs}\n`);
  const stock = "*.mjs text eol=lf\n*.jsonl merge=union\n";
  assert.equal(topUpHarnessGitattributes(stock), stock, "a stock copy is refreshed, not topped up");
  assert.equal(topUpHarnessGitattributes(""), `${HARNESS_GITIGNORE_MARKER}\n${line}\n${refs}\n`);
});

test("the stock .gitattributes carries every harness line a stock copy skips", () => {
  const stock = readFileSync(new URL("../../.gitattributes", import.meta.url), "utf8");
  const have = new Set(stock.split(/\r?\n/).map((l) => l.trim()));
  for (const l of HARNESS_GITATTRIBUTES_LINES)
    assert.ok(have.has(l) || (l.endsWith("merge=union") && have.has("*.jsonl merge=union")), l);
});

test("install tops up a project's own .gitattributes and leaves a stock one byte-identical", () => {
  const manifest = JSON.stringify({ managed: { files: [".gitattributes"], directories: [] } });
  const union = "*.jsonl merge=union\n";
  const own = seedSplitFs({
    ".playdreams/template-manifest.json": manifest,
    ".gitattributes": union,
    "target/.gitattributes": "*.psd binary\n",
  });
  const report = install({ fsLike: own, sourceRoot: ".", targetRoot: "target" });
  assert.equal(report.gitattributesMerged, true);
  const text = own._f["target/.gitattributes"];
  assert.ok(text.startsWith("*.psd binary\n"), "the project's lines stay first and intact");
  assert.ok(text.split("\n").includes(HARNESS_GITATTRIBUTES_LINES[0]));
  install({ fsLike: own, sourceRoot: ".", targetRoot: "target" });
  assert.equal(own._f["target/.gitattributes"], text, "a re-install adds nothing");
  const stock = seedSplitFs({
    ".playdreams/template-manifest.json": manifest,
    ".gitattributes": union,
    "target/.gitattributes": union,
  });
  const again = install({ fsLike: stock, sourceRoot: ".", targetRoot: "target" });
  assert.equal(again.gitattributesMerged, false);
  assert.equal(stock._f["target/.gitattributes"], union);
});

test("every .playdreams/var/ ignore rule is subdirectory-matching, not root-anchored", () => {
  // A gitignore pattern containing a slash is anchored to the repo root. The un-prefixed form
  // therefore ignored ONLY the real state dir and left a stray `.playdreams/var/state/` in a
  // SUBDIRECTORY fully committable — which is how a hook-liveness.json nearly rode into a
  // commit on an ordinary `git add resources/…`.
  const varRules = HARNESS_GITIGNORE_LINES.filter((l) => l.includes(".playdreams/var/"));
  assert.ok(varRules.length >= 10, `expected the var/ family, got ${varRules.length}`);
  for (const r of varRules)
    assert.ok(
      r.startsWith("**/") || r.startsWith("*/**/"),
      `"${r}" is root-anchored — a stray copy in a subdirectory would stay committable`,
    );
});

test("the stray dirs the cwd bug produced are all covered by a rule", () => {
  const covered = (p) =>
    HARNESS_GITIGNORE_LINES.some((rule) => {
      if (!rule.startsWith("**/") && !rule.startsWith("*/**/")) return false;
      const tail = rule.replace(/^\*\/\*\*\//, "").replace(/^\*\*\//, "");
      return p.includes(tail.replace(/\/$/, ""));
    });
  for (const d of [
    "screenshots/.playdreams/var/state/",
    "resources/weapons/.playdreams/var/state/",
    "assets/sprites/rooms/lobby/.playdreams/var/state/",
    "scripts/enemies/.playdreams/var/memory/",
  ])
    assert.ok(covered(d), `no rule covers ${d}`);
});

test("topUpHarnessGitignore adds only MISSING rules and never drops a project's own lines", () => {
  // The real update path: a project installed before the `**/` fix already has the marker, so
  // append-if-marker-absent no-opped and the fix never reached it.
  const stale = `Library/\n\n${HARNESS_GITIGNORE_MARKER}\nnode_modules/\n.playdreams/var/state/\n# my own\nbuild/\n`;
  const out = topUpHarnessGitignore(stale);
  assert.match(out, /Library\//, "user lines before the block survive");
  assert.match(out, /# my own/, "user lines inside/after the block survive");
  assert.match(out, /build\//);
  assert.match(out, /\*\*\/\.playdreams\/var\/state\//, "the subdirectory-safe rule is added");
  assert.ok(out.includes("\n.playdreams/var/state/\n"), "the old rule is left alone, not deleted");
  // A rule it already had is not duplicated.
  assert.equal(out.match(/^node_modules\/$/gm).length, 1);
});

test("topUpHarnessGitignore is idempotent, and a no-op when nothing is missing", () => {
  const full = gitignoreWithHarnessSection("Library/\n");
  assert.equal(topUpHarnessGitignore(full), full, "nothing missing => byte-identical");
  const once = topUpHarnessGitignore(`x/\n${HARNESS_GITIGNORE_MARKER}\nnode_modules/\n`);
  assert.equal(topUpHarnessGitignore(once), once, "second pass changes nothing");
});

test("a topped-up file is still fully strippable (eject leaves no harness lines)", () => {
  // The top-up writes the marker VERBATIM so strip — which matches it exactly and handles more
  // than one — still removes every block. A decorated header would strand it.
  const topped = topUpHarnessGitignore(`Library/\n\n${HARNESS_GITIGNORE_MARKER}\nnode_modules/\n`);
  const stripped = stripHarnessGitignoreSection(topped);
  assert.ok(!stripped.includes(HARNESS_GITIGNORE_MARKER));
  assert.ok(!stripped.includes("**/.playdreams/var/state/"));
  assert.match(stripped, /Library\//);
});

test("gitignoreWithHarnessSection tops up an existing block instead of no-opping", () => {
  const stale = `${HARNESS_GITIGNORE_MARKER}\nnode_modules/\n`;
  const out = gitignoreWithHarnessSection(stale);
  assert.notEqual(out, stale, "an out-of-date block must be brought forward");
  assert.match(out, /\*\*\/\.playdreams\/var\/state\//);
  assert.equal(gitignoreWithHarnessSection(out), out, "still idempotent");
});

test("readEngineGitignoreFragment: unity covers the MCP credential; web only release output; empty for others; comments stripped", () => {
  const unity = readEngineGitignoreFragment({ readFileSync }, REPO_ROOT, "unity");
  assert.ok(unity.length > 0, "unity ships a gitignore fragment");
  assert.ok(
    unity.includes("mcpServer.json"),
    "the per-machine MCP relay credential json is covered",
  );
  assert.ok(unity.includes("[Ll]ibrary/"), "standard Unity import artifacts are covered");
  assert.ok(
    unity.includes("[Uu]ser[Ss]ettings/"),
    "UserSettings/ (where the editor stores its per-machine credential) is covered",
  );
  assert.ok(!unity.some((l) => l.startsWith("#")), "comment lines are stripped from the rules");
  // No fragment for the other engines / unknown → nothing appended.
  assert.deepEqual(readEngineGitignoreFragment({ readFileSync }, REPO_ROOT, "godot"), []);
  // Web: the output of JS game releases, and nothing else.
  assert.deepEqual(readEngineGitignoreFragment({ readFileSync }, REPO_ROOT, "web"), [
    "/release/*/builds/",
    "/release/*/mobile/www/",
    "/release/*/store-bundle/",
  ]);
  assert.deepEqual(readEngineGitignoreFragment({ readFileSync }, REPO_ROOT, undefined), []);
});

test("harnessGitignoreLines: engine lines thread under the marker; [] is byte-identical", () => {
  assert.deepEqual(harnessGitignoreLines(), HARNESS_GITIGNORE_LINES);
  assert.deepEqual(harnessGitignoreLines([]), HARNESS_GITIGNORE_LINES);
  const eng = ["[Ll]ibrary/", "mcpServer.json"];
  const merged = harnessGitignoreLines(eng);
  assert.ok(merged.includes("mcpServer.json"), "engine lines are present");
  assert.ok(merged.includes("node_modules/"), "the agnostic block is preserved");
  assert.equal(merged[merged.length - 1], "", "the trailing blank sentinel is preserved");
  // Engine lines sit AFTER the agnostic rules, BEFORE the trailing blank.
  assert.ok(merged.indexOf("mcpServer.json") > merged.indexOf("node_modules/"));
});

test("gitignore merge threads engine lines idempotently (first install + top-up)", () => {
  const eng = ["[Ll]ibrary/", "mcpServer.json"];
  const first = gitignoreWithHarnessSection("Assets/\n", eng);
  assert.match(first, /^mcpServer\.json$/m, "engine credential rule lands on first install");
  assert.match(first, /^node_modules\/$/m, "the agnostic block lands too");
  assert.match(first, /Assets\//, "the project's own line survives");
  assert.equal(gitignoreWithHarnessSection(first, eng), first, "idempotent");
  // A project that installed the agnostic block earlier gets the engine lines on top-up.
  const agnostic = gitignoreWithHarnessSection("Assets/\n");
  assert.doesNotMatch(agnostic, /^mcpServer\.json$/m);
  const topped = topUpHarnessGitignore(agnostic, eng);
  assert.match(topped, /^mcpServer\.json$/m, "engine lines added on top-up");
  assert.equal(topUpHarnessGitignore(topped, eng), topped, "top-up idempotent");
});

test("harness gitignore block ignores the .playdreams/.cache tree in every nested project", () => {
  assert.ok(HARNESS_GITIGNORE_LINES.includes("**/.playdreams/.cache/"));
  const fresh = gitignoreWithHarnessSection("");
  assert.equal(fresh.split("\n").filter((l) => l === "**/.playdreams/.cache/").length, 1);
});

test("harness gitignore block ignores agent worktree directories, and tops them up once", () => {
  for (const rule of [".claude/worktrees/", ".worktrees/"]) {
    assert.ok(HARNESS_GITIGNORE_LINES.includes(rule), `${rule} missing`);
    const old = `${HARNESS_GITIGNORE_LINES.filter((l) => l !== rule).join("\n")}\n`;
    const once = topUpHarnessGitignore(old);
    assert.equal(once.split("\n").filter((l) => l === rule).length, 1);
    assert.equal(topUpHarnessGitignore(once), once);
  }
});

test("an install that predates the cache rule gets it appended once, and only once", () => {
  const old = `${HARNESS_GITIGNORE_LINES.filter((l) => l !== "**/.playdreams/.cache/").join("\n")}\nmy-own/\n`;
  const once = topUpHarnessGitignore(old);
  const twice = topUpHarnessGitignore(once);
  assert.equal(once.split("\n").filter((l) => l === "**/.playdreams/.cache/").length, 1);
  assert.equal(twice, once);
  assert.ok(once.includes("my-own/"));
  assert.equal(once.split("\n").filter((l) => l === HARNESS_GITIGNORE_MARKER).length, 2);
});
