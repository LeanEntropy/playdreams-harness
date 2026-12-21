// Doc-command contract (B08): the commands the canonical docs PRESCRIBE must be ones that work.
// Agents copy command lines out of these docs verbatim, so a wrong value in a doc is a wrong value
// in every run that reads it. Decidable rules over every canonical `.md` under `.playdreams/`
// (the generated `.claude/**` projections and vendored `_bmad/` are out of scope; `.playdreams/var/`
// is runtime state, not doctrine):
//   1. every `--outcome <v>` (commands, prose and tables alike) names values its CLI accepts: the
//      CLI named last before it in the paragraph (telemetry.mjs -> telemetry's AGENT_OUTCOMES), else
//      run-log's AGENT_OUTCOMES; a `run-log.mjs add` command must carry `--outcome` at all;
//   2. no doc prescribes `godot --check` / `--check-only` as a gate (any Godot command token:
//      godot, godot.exe, $GODOT_BIN, "${GODOT_BIN}", %GODOT_BIN%, $env:GODOT_BIN) — in prose the
//      line must say why not ("not" / "never" / "blind spot"); inside a fence only with an explicit
//      marker comment (`# never` / `# do not use` / `# blind spot`) on or right above the line;
//   3. the dev-story wrapper's full-suite GUT command equals the canonical one in `_gut-testing.md`
//      (both marked by a `# canonical full-suite GUT` comment line inside a fence).
//   4. the doctrine text an emitter (opus-compat-rules.mjs) WRITES into projects obeys rule 2.
// Inside fences, `\` (sh), `^` (cmd) and "`" (PowerShell) line continuations are joined first, so a
// command split over lines is judged whole.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { GRANT_LINE_RE, parseGrantLines } from "../hooks/ownership-grant.mjs";
import { RULES as COMPAT_RULES, FLOOR_PATCH } from "./opus-compat-rules.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { AGENT_OUTCOMES } from "./run-log.mjs";
import { AGENT_OUTCOMES as TELEMETRY_OUTCOMES } from "./telemetry.mjs";

const PLAYDREAMS = join(HARNESS_ROOT, ".playdreams");
const WRAPPER = join(PLAYDREAMS, "agent-extensions", "_dev-story-harness-wrapper.md");
const GUT_DOC = join(PLAYDREAMS, "engines", "godot", "agent-extensions", "_gut-testing.md");
const SKIP_DIRS = new Set(["var", "node_modules", "_bmad"]);

function mdFiles(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) mdFiles(join(dir, ent.name), out);
    } else if (ent.name.endsWith(".md")) out.push(join(dir, ent.name));
  }
  return out;
}

const CONTINUATION = /\s[\\^`]$/; // sh \, cmd ^, PowerShell ` ending a fenced line
const MARKER = /#\s*(?:never|do not use|blind spot)\b/i;

/** Logical lines: 1-based number, whether inside a ``` fence (fenced continuations joined), and
 * `marked` when the line or the previous non-empty one carries a warning marker comment. */
function lines(text) {
  let inFence = false;
  let open = null;
  const out = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const isFence = raw.trim().startsWith("```");
    if (isFence) inFence = !inFence;
    const fenced = inFence || isFence;
    if (open && fenced && !isFence)
      open.line = `${open.line.replace(CONTINUATION, "")} ${raw.trim()}`;
    else {
      open = { n: i + 1, line: raw, fenced };
      out.push(open);
    }
    if (!(fenced && !isFence && CONTINUATION.test(open.line.trimEnd()))) open = null;
  }
  return out.map((l, k) => {
    const prev = out
      .slice(0, k)
      .reverse()
      .find((p) => p.line.trim() !== "");
    return { ...l, marked: MARKER.test(l.line) || (!!prev && MARKER.test(prev.line)) };
  });
}

const OUTCOME_FLAG = /--outcome[ =]+([^\s`)"',;]+)/g;
const CLI_OUTCOMES = [
  [/run-log\.mjs/g, AGENT_OUTCOMES],
  [/telemetry\.mjs/g, TELEMETRY_OUTCOMES],
];

/** The outcome set of the CLI named last before `at` in `para` (run-log's when none is). */
function outcomesAt(para, at) {
  let best = { i: -1, set: AGENT_OUTCOMES };
  for (const [re, set] of CLI_OUTCOMES)
    for (const m of para.matchAll(re))
      if (m.index < at && m.index > best.i) best = { i: m.index, set };
  return best.set;
}

/** Rule 1 — returns { seen, violations } over every `--outcome` in one doc. */
function runLogViolations(text) {
  const violations = [];
  let seen = 0;
  let para = "";
  for (const { n, line } of lines(text)) {
    if (line.trim() === "") para = "";
    const offset = para.length + 1;
    para = `${para}\n${line}`;
    if (line.includes("run-log.mjs add")) {
      seen++;
      if (/node\s+\S*run-log\.mjs add/.test(line) && !/--outcome\b/.test(line))
        violations.push(`${n}: command without --outcome`);
    }
    for (const m of line.matchAll(OUTCOME_FLAG)) {
      const set = outcomesAt(para, offset + m.index);
      for (const v of m[1].split("|"))
        if (!set.includes(v))
          violations.push(`${n}: --outcome ${v} is not one of ${set.join("|")}`);
    }
  }
  return { seen, violations };
}

const GODOT_CMD = String.raw`(?:\bgodot(?:\.exe)?\b|\$\{GODOT_BIN\}|\$GODOT_BIN\b|%GODOT_BIN%|\$env:GODOT_BIN\b)`;
const CHECK_GATE = new RegExp(String.raw`--check-only\b|${GODOT_CMD}[^\n]*?\s--check\b(?!-)`, "i");
const WARNS = /\bnot\b|\bnever\b|blind spot/i;

const WARN_WINDOW = 60; // the warning must sit next to the command, not anywhere on a long line

/** Rule 2 — lines that name the Godot check as a command without warning against it. */
function checkGateViolations(text) {
  return lines(text)
    .filter(({ line, fenced, marked }) => {
      const m = CHECK_GATE.exec(line);
      if (!m) return false;
      if (fenced) return !marked;
      const near = line.slice(
        Math.max(0, m.index - WARN_WINDOW),
        m.index + m[0].length + WARN_WINDOW,
      );
      return !WARNS.test(near);
    })
    .map(({ n, line }) => `${n}: ${line.trim()}`);
}

/** Rule 3 — the command line after the `# canonical full-suite GUT` marker inside a fence. */
function canonicalGutCommands(text) {
  const ls = lines(text);
  const found = [];
  for (let i = 0; i < ls.length; i++) {
    if (!ls[i].fenced || !/^#\s*canonical full-suite GUT\b/.test(ls[i].line.trim())) continue;
    const next = ls.slice(i + 1).find((l) => l.line.trim() !== "");
    if (next?.fenced && !next.line.trim().startsWith("```")) found.push(next.line.trim());
  }
  return found;
}

const docs = mdFiles(PLAYDREAMS);

test("the doc scan is non-empty and covers the docs this contract is about", () => {
  assert.ok(docs.length > 50, `expected many canonical docs, found ${docs.length}`);
  for (const f of [WRAPPER, GUT_DOC]) assert.ok(docs.includes(f), `${f} not scanned`);
});

test("rule 1: every --outcome in the docs names values its CLI accepts", () => {
  let seen = 0;
  const bad = [];
  for (const f of docs) {
    const r = runLogViolations(readFileSync(f, "utf8"));
    seen += r.seen;
    for (const v of r.violations) bad.push(`${relative(HARNESS_ROOT, f)}:${v}`);
  }
  assert.ok(seen >= 4, `expected run-log.mjs add lines in the docs, found ${seen}`);
  assert.deepEqual(bad, []);
});

test("rule 2: no doc prescribes godot --check / --check-only as a gate", () => {
  const bad = [];
  for (const f of docs)
    for (const v of checkGateViolations(readFileSync(f, "utf8")))
      bad.push(`${relative(HARNESS_ROOT, f)}:${v}`);
  assert.deepEqual(bad, []);
});

test("rule 3: the wrapper's full-suite GUT command equals the canonical one in _gut-testing.md", () => {
  const canon = canonicalGutCommands(readFileSync(GUT_DOC, "utf8"));
  const wrapper = canonicalGutCommands(readFileSync(WRAPPER, "utf8"));
  assert.equal(
    canon.length,
    1,
    "_gut-testing.md must mark exactly one canonical full-suite GUT command",
  );
  assert.match(canon[0], /gut_cmdln\.gd/);
  assert.deepEqual(wrapper, canon);
});

test("the wrapper's OWNERSHIP-GRANT template matches the hook's regex but grants nothing", () => {
  const wrapper = readFileSync(WRAPPER, "utf8");
  const tpl = wrapper.split(/\r?\n/).filter((l) => GRANT_LINE_RE.test(l));
  assert.equal(tpl.length, 1, "wrapper must carry exactly one whole-line grant template");
  assert.deepEqual(parseGrantLines(wrapper), { grants: [], errors: [] }, "pasting must not grant");
  const real = tpl[0].replace("<track>", "jen").replace("<glob>", "tests/visual/**");
  assert.deepEqual(parseGrantLines(real).grants, [{ track: "jen", glob: "tests/visual/**" }]);
  assert.match(wrapper, /ownership\.mjs --claim-track/);
});

test("the compile gate and the two-step red's import step are named in the docs", () => {
  const wrapper = readFileSync(WRAPPER, "utf8");
  assert.match(wrapper, /blind spot/i, "wrapper must state the --check-only autoload blind spot");
  assert.match(wrapper, /godot-import\.mjs/);
  const red = wrapper.slice(wrapper.indexOf("two-step red"));
  assert.match(
    red.slice(0, 1500),
    /class_name[\s\S]*godot-import\.mjs/,
    "two-step red must name the import step",
  );
  assert.match(wrapper, /--outcome fail --blocked/);
});

const RL = "node .playdreams/scripts/run-log.mjs add --role r --model m";
const fence = (...ls) => ["```bash", ...ls, "```"].join("\n");

test("negative controls, rule 1: bad outcomes are flagged in commands, prose and tables", () => {
  const flagged = [
    `\`${RL} --outcome blocked\``,
    `\`${RL} --outcome ok|pass\``,
    `\`${RL}\``,
    "Report it with `--outcome done` when finished.",
    "| step | `--outcome success` |",
    "`node .playdreams/scripts/telemetry.mjs agent --agent jen --outcome pass`",
    fence(`${RL} \\`, "  --outcome blocked"),
  ];
  for (const t of flagged) assert.equal(runLogViolations(t).violations.length, 1, t);
  const ok = [
    `\`${RL} --outcome pass|fail|partial\``,
    `\`${RL} --outcome fail --blocked\``,
    "Returning BLOCKED is `--outcome fail --blocked`.",
    "`node .playdreams/scripts/telemetry.mjs agent --agent jen --outcome accepted|revised`",
    "Run `telemetry.mjs agent --agent jen` and, on a no,\n`--outcome revised`.",
    fence(`${RL} \\`, "  --outcome pass"),
    fence(`${RL} \``, "  --outcome partial"),
  ];
  for (const t of ok) assert.deepEqual(runLogViolations(t).violations, [], t);
});

test("negative controls, rule 2: every Godot token, continuations and fence markers", () => {
  const flagged = [
    "Validate with `godot --headless --check`.",
    "Run `godot --headless --check` and report the actual exit code and its output back; a vague claim of done is not a result.",
    "Run `godot.exe --headless --check`.",
    "Run `$GODOT_BIN --headless --check`.",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal shell ${VAR} expansion fixture
    'Run `"${GODOT_BIN}" --headless --check`.',
    "Run `%GODOT_BIN% --check`.",
    "Run `& $env:GODOT_BIN --headless --check`.",
    fence("godot --headless --script x.gd --check-only"),
    fence("godot --headless \\", "  --check"),
    fence("& $env:GODOT_BIN --headless `", "  --check"),
    fence("%GODOT_BIN% --headless ^", "  --check"),
  ];
  for (const t of flagged) assert.equal(checkGateViolations(t).length, 1, t);
  const ok = [
    "Never use `godot --check-only` as a gate: autoload blind spot.",
    fence("godot --headless --script x.gd --check-only  # never: autoload blind spot"),
    fence("# do not use: autoload blind spot", "godot --headless --check"),
    fence("godot --headless --path . --import"),
  ];
  for (const t of ok) assert.deepEqual(checkGateViolations(t), [], t);
});

test("negative controls, rule 3: only a fenced marker names the canonical command", () => {
  assert.deepEqual(canonicalGutCommands("```\n# canonical full-suite GUT\ngodot -s a\n```"), [
    "godot -s a",
  ]);
  assert.deepEqual(canonicalGutCommands("# canonical full-suite GUT\ngodot -s a"), []);
});

// Rule 4 — modules that EMIT doc/rule text into other projects. Only the emitted strings are judged
// (a `from` pattern a migration detects, or detector/test code naming the flag, is not emitted).
// Scope is deliberately narrow: add a module here when it starts writing doctrine text.
function emittedTexts(rules) {
  const out = [];
  for (const r of rules) {
    for (const p of r.pairs ?? []) out.push(p.to);
    for (const s of r.subs ?? []) out.push(s.to);
    for (const i of r.inserts ?? []) out.push(i.insert);
    if (typeof r.suggestion === "string") out.push(r.suggestion);
  }
  return out.filter((t) => typeof t === "string");
}

test("rule 4: no emitter (opus-compat-rules.mjs) writes a godot --check gate into a project", () => {
  const texts = [...emittedTexts(COMPAT_RULES), ...FLOOR_PATCH];
  assert.ok(texts.length > 5, `expected emitted texts, found ${texts.length}`);
  const bad = texts.flatMap((t) => checkGateViolations(t));
  assert.deepEqual(bad, []);
});

test("negative controls, rule 4: an emitted check is flagged, a detected one is not", () => {
  const rules = [
    { pairs: [{ from: "run `godot --headless --check`", to: "Run `godot --headless --check`." }] },
    { suggestion: "Gate on `godot --check-only`." },
  ];
  assert.equal(emittedTexts(rules).flatMap((t) => checkGateViolations(t)).length, 2);
  const ok = [{ pairs: [{ from: "run `godot --headless --check`", to: "Run `validate`." }] }];
  assert.deepEqual(
    emittedTexts(ok).flatMap((t) => checkGateViolations(t)),
    [],
  );
});
