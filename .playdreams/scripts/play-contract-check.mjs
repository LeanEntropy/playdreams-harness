#!/usr/bin/env node
// play-contract-check — ADVISORY read of the five-line play contract in docs/game-brief.md.
//
//   node .playdreams/scripts/play-contract-check.mjs [--brief <path>] [--root <dir>]
//
// The contract (written by Civi under a `## Play contract` heading, one line each):
//   Promise      the fantasy in one line
//   Player verb  what the player does
//   Pressure     what pushes back / how the player can fail
//   Recovery     how the player recovers from a miss — names WHAT RESETS
//   Proof        an observable outcome: the INPUT, the EXPECTED outcome value, and that doing
//                nothing must not progress (the line a divergence smoke can be written from)
//
// WHY ADVISORY. A section lint rewards empty compliance: five headings with "TBD" under them pass
// a presence check. So this reads the CONTENT (placeholder words, too few words, a Proof with no
// named input or expected value, a Recovery that never says what resets) — and still never blocks:
// the brief is a design conversation, the prototype lane has no gates, and a heuristic this coarse
// must not be able to stop work. Prints findings JSON; ALWAYS exits 0 (usage error: 2).
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const FIELDS = [
  { key: "promise", label: "Promise" },
  { key: "verb", label: "Player verb" },
  { key: "pressure", label: "Pressure" },
  { key: "recovery", label: "Recovery" },
  { key: "proof", label: "Proof" },
];
// A line under this many words is a label, not a contract line.
export const MIN_WORDS = 4;

const HEADING_RE = /^(#{1,6})\s+.*play\s+contract/i;
const PLACEHOLDER_RE =
  /\b(tbd|tba|todo|fixme|lorem|ipsum|placeholder|xxx+|fill\s+in|to\s+be\s+(decided|defined|determined)|n\/a)\b|<[^>]*>|\.\.\.|…/i;
const RESET_RE =
  /\b(reset|resets|restart|restarts|respawn|respawns|restore|restores|refill|refills|clear|clears|cleared|rewind|rewinds|retry|retries|returns?\s+to|back\s+to|starts?\s+over)\b/i;
const INPUT_RE =
  /\b(press(es|ing)?|tap(s|ping)?|click(s|ing)?|swipe(s)?|drag(s)?|hold(s|ing)?|release(s)?|key(s)?|button(s)?|arrow\w*|space(bar)?|enter|mouse|pointer|touch(es)?|joystick|stick|trigger|wasd|input)\b|`[^`]+`/i;
const EXPECT_RE =
  /(->|→|=>|==|!=|≥|≤|>=|<=|\bexpect(s|ed)?\b|\bbecomes?\b|\bequals?\b|\bshould\b|\breads?\b|\bshows?\b|\bincrease[sd]?\b|\bdecrease[sd]?\b|\bgoes\s+(to|from)\b|=\s*\S)/i;
const VALUE_RE = /\d|`[^`]+`|\b(true|false|win|won|lose|lost|over|cleared|complete|dead|alive)\b/i;
const IDLE_RE =
  /\b(no[\s-]input|doing\s+nothing|do(es)?\s+nothing|idle|without\s+(any\s+)?input|nothing\s+(pressed|tapped|clicked)|untouched|no\s+keys?)\b/i;

const words = (s) => s.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;

/** Locate the `## Play contract` block: the lines from its heading to the next same-or-higher one. */
export function contractBlock(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => HEADING_RE.test(l));
  if (start < 0) return null;
  const depth = lines[start].match(HEADING_RE)[1].length;
  const body = [];
  for (const l of lines.slice(start + 1)) {
    const h = l.match(/^(#{1,6})\s/);
    if (h && h[1].length <= depth) break;
    body.push(l);
  }
  return body;
}

/** `- **Promise:** text`, `Promise: text`, `**Player verb** — text` → { key: text }. */
export function parseContract(text) {
  const block = contractBlock(text);
  if (!block) return null;
  const out = {};
  for (const raw of block) {
    const l = raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/\*\*|__/g, "");
    for (const f of FIELDS) {
      const re = new RegExp(`^\\s*${f.label.replace(" ", "\\s+")}\\s*(?::|—|–|-)\\s*(.*)$`, "i");
      const m = l.match(re);
      if (m && out[f.key] === undefined) out[f.key] = m[1].trim();
    }
  }
  return out;
}

const finding = (field, code, message) => ({ field, code, message });

/** Pure: brief text → { status, findings, contract }. status: clean | advisory | absent. */
export function checkContract(text) {
  if (text == null)
    return {
      status: "absent",
      findings: [finding(null, "brief-missing", "no game brief to read")],
      contract: null,
    };
  const c = parseContract(text);
  if (!c)
    return {
      status: "advisory",
      findings: [
        finding(
          null,
          "section-missing",
          "no `## Play contract` section — add the five lines: Promise, Player verb, Pressure, Recovery, Proof",
        ),
      ],
      contract: null,
    };
  const findings = [];
  for (const { key, label } of FIELDS) {
    const v = c[key];
    if (v === undefined) {
      findings.push(finding(key, "line-missing", `no ${label} line`));
      continue;
    }
    if (!v || PLACEHOLDER_RE.test(v)) {
      findings.push(finding(key, "boilerplate", `${label} is empty or a placeholder`));
      continue;
    }
    if (words(v) < MIN_WORDS)
      findings.push(
        finding(key, "too-short", `${label} has under ${MIN_WORDS} words — say it concretely`),
      );
  }
  const rec = c.recovery;
  if (rec && !PLACEHOLDER_RE.test(rec) && !RESET_RE.test(rec))
    findings.push(
      finding(
        "recovery",
        "no-reset",
        "Recovery does not name what resets (e.g. 'the ball respawns at the paddle; the combo resets to 0')",
      ),
    );
  const pr = c.proof;
  if (pr && !PLACEHOLDER_RE.test(pr)) {
    if (!INPUT_RE.test(pr))
      findings.push(
        finding("proof", "no-input", "Proof does not name the input (key, tap, click…)"),
      );
    if (!EXPECT_RE.test(pr) || !VALUE_RE.test(pr))
      findings.push(
        finding(
          "proof",
          "no-expected-outcome",
          "Proof does not name the expected outcome value (e.g. '→ `score` = 1')",
        ),
      );
    if (!IDLE_RE.test(pr))
      findings.push(
        finding(
          "proof",
          "no-idle-control",
          "Proof does not say that doing nothing must not progress",
        ),
      );
  }
  return { status: findings.length ? "advisory" : "clean", findings, contract: c };
}

export function readBrief(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function main(argv) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  for (const n of ["brief", "root"])
    if (argv.includes(`--${n}`) && !flag(n)) {
      console.error(`[play-contract-check] --${n} needs a value`);
      process.exit(2); // usage error (an imperative CLI, not a gate)
    }
  const root = resolve(flag("root") ?? process.cwd());
  const b = flag("brief") ?? "docs/game-brief.md";
  const path = isAbsolute(b) ? b : join(root, b);
  const res = checkContract(readBrief(path));
  console.log(
    JSON.stringify({ tool: "play-contract-check", advisory: true, brief: path, ...res }, null, 2),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2));
