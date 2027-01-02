// The dev-story wrapper is pasted into every implementer / reviewer dispatch. A handful of its
// sentences are load-bearing by external contract (the model guidance says "keep it as written"),
// so they are pinned here BYTE-EXACT and counted: once, as prose, outside any code fence. A paste
// of the wrapper into a fenced example must never satisfy the check, and a duplicate must fail it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const WRAPPER = join(
  repoRoot(import.meta.url),
  ".playdreams/agent-extensions/_dev-story-harness-wrapper.md",
);
const text = () => readFileSync(WRAPPER, "utf8").replace(/\r\n/g, "\n");

// Lines outside ``` fences, joined back so a sentence wrapped across lines still matches.
export function proseOutsideFences(md) {
  let fenced = false;
  const kept = [];
  for (const line of md.split("\n")) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) kept.push(line);
  }
  return kept.join("\n").replace(/\s+/g, " ");
}

function countOf(hay, needle) {
  return hay.split(needle).length - 1;
}

test("proseOutsideFences drops fenced blocks and rejoins wrapped lines", () => {
  const md = "a\nb\n```\nSECRET\n```\nc\n  d";
  const p = proseOutsideFences(md);
  assert.equal(p.includes("SECRET"), false);
  assert.equal(p, "a b c d");
});

test("the autonomy sentence appears once, verbatim, in the implementation section, outside fences", () => {
  // Prompting Claude Fable 5.1, "Finishing the whole task": "The opening sentence, which tells the
  // model the user isn't watching, carries much of the effect. Keep it as written."
  const sentence =
    "The user is not watching in real time and cannot answer questions mid-task, so asking " +
    "'Want me to…?' or 'Shall I…?' will block the work.";
  const prose = proseOutsideFences(text());
  assert.equal(countOf(prose, sentence), 1, "exactly one verbatim copy outside code fences");
  const idx = prose.indexOf(sentence);
  const impl = prose.indexOf("## Implementation dispatch");
  const review = prose.indexOf("## Review dispatch");
  assert.ok(impl >= 0 && review > impl, "both section headings exist, implementation first");
  assert.ok(idx > impl && idx < review, "it sits in the implementation section");
  // The harness's own ambiguity channel stays beside it — the sentence never removes it.
  assert.ok(
    prose.includes("a destructive step or a genuine scope ambiguity is still a hand-back question"),
    "the hand-back question for destructive/ambiguous work is kept in the same bullet",
  );
});

test("the review AC-coverage bullet names the --untagged test-sprawl check", () => {
  const prose = proseOutsideFences(text());
  const review = prose.slice(prose.indexOf("## Review dispatch"));
  assert.ok(review.includes("ac-coverage.mjs --json"), "the existing coverage call is still there");
  assert.equal(countOf(review, "`--untagged` lists tests no AC claims"), 1);
});

test("the test-integrity baseline runs in a clean checkout pinned to the start commit, never a stash", () => {
  const prose = proseOutsideFences(text());
  const impl = prose.slice(
    prose.indexOf("## Implementation dispatch"),
    prose.indexOf("## Review dispatch"),
  );
  const cmd = "node .playdreams/scripts/clean-baseline.mjs --commit <start-sha> -- <suite command>";
  assert.equal(countOf(impl, cmd), 1);
  assert.ok(impl.includes("disposable clean checkout pinned to the feature's start commit"));
  assert.ok(impl.includes("never run the suite in the working tree instead"));
  const stashBaseline = new RegExp(["git", "stash", "(-u|pop)"].join(" "));
  assert.equal(stashBaseline.test(prose), false, "no stash-based baseline survives anywhere");
});
