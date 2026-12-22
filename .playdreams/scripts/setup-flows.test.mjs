// The setup flows and the PD key: new-game, setup-game and install-to-existing-game print the trial
// line and never sign in (sign-in plan §9); the update flow points at the snippet; all four allow
// pd-key.mjs without a prompt; the snippet's command list is pd-key --help and its fix table is the
// shipped FIX_LINES.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FIX_LINES } from "./lib/pd-key-reasons.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const SNIPPET = ".playdreams/agent-extensions/_pd-key-setup.md";
const FLOWS = ["new-game", "setup-game", "install-to-existing-game", "update-playdreams-harness"];
const DIR = ["$", "{CLAUDE_PROJECT_DIR}"].join(""); // the literal Claude Code placeholder
const TELEMETRY = `Bash(node "${DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)`;
const PD_KEY = `Bash(node "${DIR}/.playdreams/scripts/pd-key.mjs" *)`;
const PROBE = `Bash(node "${DIR}/.playdreams/scripts/mcp-probe.mjs" *)`;
const section = (text, heading) => {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(heading);
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return end < 0 ? rest : rest.slice(0, end);
};

const TRIAL_LINE =
  "PlayDreams services start on a free 7-day trial. Sign in any time with Google or GitHub: the Keys page or say 'sign me in'.";

test("new-game, setup-game and install-to-existing-game print the trial line and never sign in", () => {
  for (const flow of FLOWS.slice(0, 3)) {
    const text = read(`.claude/commands/${flow}.md`).replace(/\n {3}/g, " ");
    assert.ok(text.includes(TRIAL_LINE), `${flow}.md tells the user the trial line`);
    assert.ok(!text.includes("_pd-key-setup.md"), `${flow}.md runs no key setup`);
    assert.doesNotMatch(text, /sign-in is required|REQUIRED: sign|any GitHub account/i);
    assert.match(text, /Don't ask for a GitHub username and don't run sign-in/);
  }
});

test("each setup flow allows the key commands without permission prompts", () => {
  for (const flow of FLOWS) {
    const text = read(`.claude/commands/${flow}.md`);
    const allowed = text.split(/\r?\n/).find((l) => l.startsWith("allowed-tools:")) ?? "";
    assert.ok(allowed.includes(TELEMETRY), `${flow}.md keeps the telemetry entry`);
    assert.ok(allowed.includes(PD_KEY), `${flow}.md allows pd-key.mjs`);
    assert.ok(allowed.includes(PROBE), `${flow}.md allows mcp-probe.mjs`);
  }
  const update = read(".claude/commands/update-playdreams-harness.md");
  assert.ok(update.includes("_pd-key-setup.md"), "the update flow points at the snippet");
  assert.ok(update.includes("follow the update variant in `_pd-key-setup.md`"));
});

test("the snippet's command list matches pd-key --help", () => {
  const r = spawnSync(process.execPath, [join(HERE, "pd-key.mjs"), "--help"], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }),
  });
  assert.equal(r.status, 0, r.stderr);
  const help = r.stdout.split(/\r?\n/).filter(Boolean);
  const listed = section(read(SNIPPET), "## Commands").filter((l) => l.startsWith("  pd-key.mjs"));
  assert.ok(!help.some((l) => /login|--github|--allow-gh/.test(l)), "no retired sign-in method");
  assert.deepEqual(listed, help);
});

test("the snippet's fix table is the shipped one", () => {
  const text = read(SNIPPET);
  for (const [reason, line] of Object.entries(FIX_LINES))
    assert.ok(text.includes(`| \`${reason}\` | \`${line}\` |`), `row for ${reason}`);
  const rows = section(text, "## Failures").filter((l) => /^\| `/.test(l));
  assert.equal(rows.length, Object.keys(FIX_LINES).length, "one row per reason, no extra rows");
  assert.match(FIX_LINES.missing, /Google or GitHub: pd-key\.mjs connect \(or the Keys page\)$/);
  assert.doesNotMatch(FIX_LINES.missing, /login --github|any GitHub account/);
});

test("the snippet asks for no username and signs in on request", () => {
  const text = read(SNIPPET);
  assert.ok(!text.includes("Your GitHub username for PlayDreams access?"), "no username question");
  assert.ok(!/email/i.test(text), "the snippet never asks for an email address");
  assert.ok(text.includes("a key is never issued on a username alone"));
  assert.ok(text.includes("## Sign in on request"));
  assert.ok(text.includes("The update never fails because of this"));
});

test("sign in on request proves pd-game-design-knowledge with the probe", () => {
  const step = section(read(SNIPPET), "## Sign in on request")
    .join("\n")
    .split(/\n(?=\d+\. )/)
    .find((s) => s.startsWith("4. "));
  assert.ok(step, "the snippet has a sign-in step 4");
  assert.ok(step.includes("pd-key.mjs ensure"));
  assert.ok(
    step.includes("mcp-probe.mjs pd-game-design-knowledge --from-base"),
    "step 4 names the probe",
  );
});

test("the orchestrator points at the snippet", () => {
  assert.ok(read(".claude/commands/orchestrator.md").includes("_pd-key-setup.md"));
});

test("the update flow completes the migration through ensure", () => {
  const update = read(".claude/commands/update-playdreams-harness.md");
  for (const [name, text] of [
    ["update-playdreams-harness.md", update],
    ["_pd-key-setup.md", read(SNIPPET)],
  ]) {
    assert.ok(text.includes("migrations/pd-gdk.mjs"), `${name} names the pd-gdk migration`);
    assert.match(text, /pending[^\n]*pd-key\.mjs ensure/, `${name}: pending → pd-key.mjs ensure`);
  }
  const summary = update.indexOf("Report the tool's summary verbatim");
  const key = update.indexOf("**PD key**");
  const restart = update.indexOf("**restart Claude Code**");
  assert.ok(summary >= 0 && key >= 0 && restart >= 0, "the three steps are present");
  assert.ok(summary < key, "the PD-key step comes after the install summary");
  assert.ok(key < restart, "the PD-key step comes before the restart line");
});
