// plan-lint-tdd — the TDD-shape rules of plan-lint (split out for the 300-line cap).
//
//   non-assertion-red (blocking) — a red step whose expected failure is a missing module or a parse
//     error fails for the wrong reason: it proves nothing about the behaviour. The wrapper's rule is
//     the two-step red — commit a stub skeleton first, so the red is a real assertion failure (I178).
//   baseline-without-command (advisory) — a recorded test baseline ("412 pass, 3 fail") with no
//     command in the same section cannot be re-measured, so the implementer compares against a
//     number nobody can reproduce.

const WRONG_REASON_RE =
  /Cannot find module|ERR_MODULE_NOT_FOUND|Parse Error|Identifier not found|Could not find type/i;
const EXPECT_RE = /\b(?:expect(?:ed|s)?|red|fail(?:s|ing)?)\b/i;
// Fences that hold expected OUTPUT or commands are checked; source-code fences are code, not a red.
const OUTPUT_LANGS = new Set(["", "text", "txt", "console", "output", "bash", "sh", "shell"]);

const BASELINE_RE = /\bbaseline\b/i;
const COUNT_RE = /\b\d+\s*(?:\/\s*\d+\s*)?(?:pass(?:ed|ing)?|fail(?:ed|s|ing)?|tests?|ok)\b/i;
const CMD_RE =
  /(?:^|`|\$\s*)(?:node|npm|pnpm|yarn|bun|deno|godot[\w.-]*|dotnet|python3?|pytest|cargo|go|make|bash|sh|pwsh|powershell)\s/;

function walk(text, visit) {
  const lines = text.split(/\r?\n/);
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*```+\s*([\w-]*)/.exec(lines[i]);
    if (m) {
      fence = fence === null ? m[1].toLowerCase() : null;
      continue;
    }
    visit(lines[i], i + 1, fence);
  }
}

export function nonAssertionReds(text) {
  const out = [];
  walk(text, (line, n, fence) => {
    if (fence !== null && !OUTPUT_LANGS.has(fence)) return;
    const hit = WRONG_REASON_RE.exec(line);
    if (!hit || !EXPECT_RE.test(line)) return;
    out.push({
      rule: "non-assertion-red",
      line: n,
      path: `plan line ${n}`,
      blocking: true,
      message: `red step expects "${hit[0]}" — that fails for the wrong reason (no module / no parse), not on an assertion; use the two-step red: commit a stub skeleton with permissive exports first, so the red is a genuine assertion failure`,
    });
  });
  return out;
}

export function baselinesWithoutCommand(text) {
  const sections = [{ baselines: [], hasCmd: false }];
  walk(text, (line, n, fence) => {
    if (fence === null && /^#+\s/.test(line)) {
      sections.push({ baselines: [], hasCmd: false });
      return;
    }
    const s = sections[sections.length - 1];
    if (CMD_RE.test(line)) s.hasCmd = true;
    if (fence === null && BASELINE_RE.test(line) && COUNT_RE.test(line)) s.baselines.push(n);
  });
  const out = [];
  for (const s of sections) {
    if (s.hasCmd) continue;
    for (const n of s.baselines)
      out.push({
        rule: "baseline-without-command",
        line: n,
        path: `plan line ${n}`,
        blocking: false,
        message:
          "recorded test baseline has no command in its section — name the exact command that produced it, so the number can be re-measured",
      });
  }
  return out;
}
