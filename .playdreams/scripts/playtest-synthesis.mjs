// playtest-synthesis — turn one playtest round's EXPORTED files into a prioritized fix list.
//
//   node .playdreams/scripts/playtest-synthesis.mjs [--session <id>]... [--out <file.md>] [--json]
//     [--replies <replies.events>] [--sessions <dir>] [--verify <verify.json>] [--root <dir>]
//
// Reads, never writes, the round's files: the playtest sessions (`<companion>/sessions/*.session.json`),
// the human's answers (`<companion>/replies.events`, JSONL) and the tool evidence (the verify record:
// smoke, capture, Jen's art verdict). Each path defaults to its place in this project and can point
// at an exported copy instead. It imports NOTHING from the Companion tool (agent-companion-separation
// test): the formats are read as data. The method is BMAD gametest's playtest analysis
// (lib/playtest-synthesis-core.mjs). Writes the markdown fix list to --out (default
// .playdreams/var/qa/playtest-fix-list.md); --json prints the result as JSON instead of the summary.
// Exit (verdict.mjs): 0 a fix list was written; 2 unverifiable — no playtest session and no verify
// record to read; 3 absent — none of the inputs exists.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { synthesize } from "./lib/playtest-synthesis-core.mjs";
import { COMPANION_DIR, FEATURE_VERIFY, HARNESS_ROOT, readJsonSafe, VAR_DIR } from "./paths.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";

export const DEFAULT_OUT = `${VAR_DIR}/qa/playtest-fix-list.md`;

/** JSONL rows; a malformed line is skipped, a missing file is null. */
export function readJsonl(p) {
  if (!existsSync(p)) return null;
  return readFileSync(p, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

export function readSessions(dir) {
  if (!existsSync(dir)) return null;
  return readdirSync(dir)
    .filter((f) => f.endsWith(".session.json"))
    .sort()
    .map((f) => readJsonSafe(path.join(dir, f), null))
    .filter(Boolean);
}

/** Resolve and read the round's inputs. `null` marks an input that does not exist. */
export function readRound({ root = HARNESS_ROOT, replies, sessions, verify, only = [] } = {}) {
  const at = (p, def) => path.resolve(root, p ?? def);
  let s = readSessions(at(sessions, `${COMPANION_DIR}/sessions`));
  if (s && only.length) s = s.filter((x) => only.includes(x.id));
  const verifyPath = at(verify, FEATURE_VERIFY);
  return {
    sessions: s,
    replies: readJsonl(at(replies, `${COMPANION_DIR}/replies.events`)),
    verify: existsSync(verifyPath) ? readJsonSafe(verifyPath, null) : null,
  };
}

const cell = (s) =>
  String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\s+/g, " ")
    .slice(0, 160);

/** The fix list as markdown, in the BMAD playtest report shape. */
export function renderFixList(r, { date = new Date().toISOString().slice(0, 10) } = {}) {
  const lines = [
    `# Playtest fix list (${date})`,
    "",
    `- Sessions: ${r.sessions.length ? r.sessions.join(", ") : "none"}`,
    `- Responses read: ${r.responses}; tool-evidence sections: ${r.toolSections}`,
    `- Fixes: ${r.fixes.length} (${["P0", "P1", "P2", "P3"].map((p) => `${p} ${r.fixes.filter((f) => f.priority === p).length}`).join(", ")})`,
    "",
    "Severity: critical blocks progression, major significantly impacts play, minor is noticeable.",
    "Pattern: note (1 mention), investigate (3+), priority (50%+ of responses), measured (tool output).",
    "",
    "## Recommendations",
    "",
  ];
  if (!r.fixes.length) lines.push("No fixes found in this round.");
  else {
    lines.push(
      "| Priority | Severity | Category | Area | Issue | Mentions | Basis | Owner | Action |",
      "|-|-|-|-|-|-|-|-|-|",
    );
    for (const f of r.fixes)
      lines.push(
        `| ${f.priority} | ${f.severity} | ${f.category} | ${cell(f.area)} | ${cell(f.issue)} | ${f.mentions}/${f.of} (${f.pattern}) | ${f.basis} | ${f.owner} | ${cell(f.action)} |`,
      );
  }
  const quoted = r.fixes.filter((f) => f.evidence.length > 1);
  if (quoted.length) {
    lines.push("", "## Evidence", "");
    for (const f of quoted) {
      lines.push(`- **${f.priority} ${cell(f.area)}** (${f.signals.join(", ") || "no signal"})`);
      for (const e of f.evidence) lines.push(`  > ${cell(e)}`);
    }
  }
  lines.push("", "## What worked", "");
  if (!r.positives.length) lines.push("Nothing positive was recorded.");
  for (const p of r.positives)
    lines.push(`- ${cell(p.text)} (${p.session ?? "tool"} / ${p.question ?? ""})`);
  lines.push(
    "",
    "## Next steps",
    "",
    "1. Reproduce every P0 before fixing it; a symptom is not a root cause (ask why five times).",
    "2. Hand P1 design items to their owner; one voice is a note, not a mandate.",
    "3. Re-run the round after the fixes and compare this list.",
    "",
  );
  return lines.join("\n");
}

function parse(argv) {
  const a = { only: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--json") a.json = true;
    else if (k === "--session") a.only.push(argv[++i]);
    else if (["--out", "--replies", "--sessions", "--verify", "--root"].includes(k))
      a[k.slice(2)] = argv[++i];
  }
  return a;
}

/** Run the synthesis; returns { verdict, result?, out? }. Writes the fix list unless nothing exists. */
export function run(opts = {}) {
  const root = path.resolve(opts.root ?? HARNESS_ROOT);
  const round = readRound({ ...opts, root });
  if (round.sessions === null && round.replies === null && round.verify === null)
    return {
      verdict: absent(
        "no exported playtest files: no sessions dir, no replies.events, no verify record — publish a playtest round first (_companion.md Playtest rounds)",
      ),
    };
  const result = synthesize({
    sessions: round.sessions ?? [],
    replies: round.replies ?? [],
    verify: round.verify,
  });
  if (!result.sessions.length && !round.verify)
    return {
      verdict: unverifiable(
        "no playtest session and no verify record to read — the round has nothing to synthesize",
      ),
    };
  const out = path.resolve(root, opts.out ?? DEFAULT_OUT);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, renderFixList(result));
  const present = [result.sessions.length > 0, round.replies !== null, round.verify !== null];
  return {
    result,
    out,
    verdict: verdict({
      status: "pass",
      checked: present.filter(Boolean).length,
      of: present.length,
      unit: "input(s)",
      subject: "playtest round",
      detail: `${result.responses} response(s), ${result.fixes.length} fix(es) -> ${out}`,
    }),
  };
}

if (isEntrypoint(import.meta.url)) {
  const a = parse(process.argv.slice(2));
  const r = run(a);
  if (a.json && r.result) console.log(JSON.stringify(r.result, null, 2));
  process.exit(report("playtest-synthesis", r.verdict));
}
