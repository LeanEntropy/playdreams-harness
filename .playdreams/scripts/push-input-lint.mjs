#!/usr/bin/env node
// push-input-lint — decidable checks for two headless-input traps in GDScript check/test scenes
// (idx31). Both make a "the click did nothing / did the wrong thing" red that proves nothing.
//
//  1. push-input-local-coords: `Viewport.push_input(ev)` for a GUI click needs `in_local_coords`
//     TRUE (the SECOND argument), or the event is placed in global coords and misses the control.
//     The default is `false`, so a SINGLE-argument `push_input(ev)` mis-positions silently. We flag
//     a `.push_input(` call whose argument list has NO second argument (no top-level comma), and a
//     two-arg call whose second argument is literally `false`.
//  2. parse-input-event-headless: `Input.parse_input_event(ev)` delivers NOTHING under `--headless`
//     (there is no OS input pump), so a check built on it asserts on an event that never arrived.
//     We flag any `parse_input_event(` call at all — in a headless check it is always inert.
//
// Heuristic and comment/string-aware (source-strip): a mention in a comment or a string never fires.
//
//   node push-input-lint.mjs <file.gd> [<file.gd> ...]   # JSON verdict, exit 1 if not ok
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { stripGdStringsAndComments } from "./lib/source-strip.mjs";
import { nonEmpty, report, verdict } from "./verdict.mjs";

// The argument text between the balanced parens that follow `.push_input`, or null if unbalanced.
// Simple depth counter over the (already string/comment-stripped) line-joined source.
function pushInputArgs(code, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < code.length; i++) {
    if (code[i] === "(") depth++;
    else if (code[i] === ")") {
      depth--;
      if (depth === 0) return code.slice(openIdx + 1, i);
    }
  }
  return null;
}

// True if the argument list has a second, top-level (comma-separated) argument.
function hasSecondArg(args) {
  let depth = 0;
  for (const ch of args) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) return true;
  }
  return false;
}

const secondArg = (args) => args.split(",").slice(1).join(",").trim();

const lineOf = (code, idx) => code.slice(0, idx).split("\n").length;

export function pushInputVerdict(files) {
  const violations = [];
  for (const f of files) {
    const stripped = stripGdStringsAndComments(f.content);

    // push_input: scan every `.push_input(` occurrence.
    for (const m of stripped.matchAll(/\.push_input\s*\(/g)) {
      const open = stripped.indexOf("(", m.index);
      const args = pushInputArgs(stripped, open);
      if (args == null) continue; // unbalanced (multi-statement lambda etc.) — skip, don't guess
      const second = hasSecondArg(args) ? secondArg(args) : null;
      if (second === null || /^false$/.test(second)) {
        violations.push({
          rule: "push-input-local-coords",
          path: f.path,
          line: lineOf(stripped, m.index),
          message:
            second === null
              ? "push_input(ev) has no in_local_coords argument — a GUI click lands in GLOBAL coords and misses the control; pass true as the second argument"
              : "push_input(ev, false) places the event in global coords — pass true so a GUI click hits the control",
        });
      }
    }

    // parse_input_event: inert headless, flag any use.
    for (const m of stripped.matchAll(/\bparse_input_event\s*\(/g)) {
      violations.push({
        rule: "parse-input-event-headless",
        path: f.path,
        line: lineOf(stripped, m.index),
        message:
          "Input.parse_input_event delivers nothing under --headless (no OS input pump) — call _gui_input/_input directly, or Viewport.push_input(ev, true)",
      });
    }
  }
  return {
    ok: violations.length === 0,
    violations,
    reason: violations.length ? `${violations.length} headless-input trap(s)` : "ok",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (paths.length === 0) {
    console.error("usage: node push-input-lint.mjs <file.gd> [<file.gd> ...]");
    process.exit(1);
  }
  const v = pushInputVerdict(paths.map((p) => ({ path: p, content: readFileSync(p, "utf8") })));
  console.log(JSON.stringify(v, null, 2));
  const empty = nonEmpty(paths.length, "GDScript file(s)", "no files given to scan");
  process.exit(
    report(
      "push-input-lint",
      empty ??
        (v.ok
          ? verdict({
              status: "pass",
              checked: paths.length,
              of: paths.length,
              unit: "GDScript file(s)",
            })
          : verdict({
              status: "fail",
              checked: paths.length,
              of: paths.length,
              unit: "GDScript file(s)",
              reason: v.reason,
            })),
    ),
  );
}
