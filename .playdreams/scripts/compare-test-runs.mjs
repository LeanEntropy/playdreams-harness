#!/usr/bin/env node
// Which tests fail only since a change, for example since a Godot upgrade. Compares two saved results:
//
//   node .playdreams/scripts/run-smoke.mjs --record-tests > old.json     (with the old version, then the new)
//   node .playdreams/scripts/compare-test-runs.mjs old.json new.json
//
// It only reads the two files: it runs no test and no Godot. What it finds is information, not an error.
// Exit 0 compared, 2 a result is missing, damaged or of a run that did not finish.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { isEntrypoint } from "./entrypoint.mjs";
import { failingTests, plainLines } from "./lib/gut-accept.mjs";
import { EXIT } from "./verdict.mjs";

const MAX = 30;

/** A saved result. PowerShell's `>` writes UTF-16 or a mark at the start: both are read. */
export function readResult(bytes) {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const text = bytes.toString(utf16 ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
  const result = JSON.parse(text);
  if (typeof result?.status !== "string") throw new Error("it is no result of run-smoke.mjs");
  return result;
}

/** Every test GUT started, as "tests/x.gd::test_y", from the lines it prints while running. */
export function startedTests(output) {
  const found = new Set();
  let script = null;
  for (const raw of plainLines(output)) {
    const line = raw.trim();
    if (line === "= Run Summary") break;
    if (/^res:\/\/\S+$/.test(line)) script = line.slice("res://".length);
    const name = /^\* ([^\s<]+)(?:<parameterized>)?$/.exec(line)?.[1];
    if (name && script) found.add(`${script}::${name}`);
  }
  return found;
}

// Numbers that are new in every run: object ids and addresses.
const steady = (s) => String(s).replace(/0x[0-9a-f]+|#-?\d+|\b\d{9,}\b/gi, "#");
const said = (t) => t.messages.map(steady).join("\n");

function facts(result) {
  const failing = failingTests(result.output);
  const started = startedTests(result.output);
  const { tests = null, failing: count = 0 } = result.collected ?? {};
  // An error outside a test (before_all) is named, but GUT does not count it as a failing test.
  const named = failing.filter((t) => !t.id.endsWith("::before_all/after_all")).length;
  return {
    tests,
    failing,
    started: started.size === tests ? started : null, // null: not every name is in the output
    unnamed: Math.max(0, count - named),
    errors: new Map((result.errors ?? []).map((e) => [steady(e), e])),
  };
}

function list(title, lines) {
  if (!lines.length) return [`${title}: none`];
  const rest = lines.length - MAX;
  return [
    `${title}: ${lines.length}`,
    ...lines.slice(0, MAX).map((l) => `  - ${l}`),
    ...(rest > 0 ? [`  ... and ${rest} more`] : []),
  ];
}
const first = (t) => `${t.id}${t.messages[0] ? `: ${t.messages[0]}` : ""}`;

/** Two results as text lines, or null when one of the runs has nothing to compare. */
export function compareRuns(before, after) {
  const [a, b] = [facts(before), facts(after)];
  if (a.tests === null || b.tests === null) return null;
  const old = new Map(a.failing.map((t) => [t.id, t]));
  const now = new Set(b.failing.map((t) => t.id));
  const gone = a.started && b.started ? [...a.started].filter((id) => !b.started.has(id)) : null;
  const fixed = a.failing.filter((t) => !now.has(t.id));
  const out = [
    `Tests that ran: ${a.tests} -> ${b.tests}`,
    ...list("New failures", b.failing.filter((t) => !old.has(t.id)).map(first)),
    ...list(
      "Failed before, now with another message",
      b.failing.filter((t) => old.has(t.id) && said(old.get(t.id)) !== said(t)).map(first),
    ),
    ...(gone
      ? list("No longer run", gone)
      : [
          "No longer run: not known, because a result does not name every test. Compare the two numbers above.",
        ]),
    ...list(
      "New engine errors",
      [...b.errors].filter(([key]) => !a.errors.has(key)).map(([, line]) => line),
    ),
    `Failed before, not now: ${fixed.length}`,
  ];
  for (const [name, f] of [
    ["old", a],
    ["new", b],
  ])
    if (f.unnamed)
      out.push(`${f.unnamed} failing tests of the ${name} result are not named in it.`);
  return out;
}

/** → { code, lines } */
export function compareFiles(files, { read = readFileSync } = {}) {
  const no = (m) => ({ code: EXIT.unverifiable, lines: [m] });
  if (files.length !== 2) return no("give two files: the old result, then the new one");
  const results = [];
  for (const f of files)
    try {
      results.push(readResult(read(f)));
    } catch (e) {
      return no(`${f} cannot be read: ${e.message}`);
    }
  const lines = compareRuns(...results);
  if (lines) return { code: EXIT.pass, lines };
  const why = results.map((r, i) => `  ${files[i]}: ${r.status}${r.note ? `, ${r.note}` : ""}`);
  return no(
    ["a run has no complete test result, so there is nothing to compare:", ...why].join("\n"),
  );
}

if (isEntrypoint(import.meta.url)) {
  const r = compareFiles(process.argv.slice(2));
  (r.code ? console.error : console.log)(`[compare-test-runs] ${r.lines.join("\n")}`);
  process.exitCode = r.code;
}
