// Test data for the guards: the harmless commands seen refused in daily work (December 2026) and, for
// each, the ones beside it that stay refused. Judged through dispatch() and NEVER executed.
const FILTER = "the word after --jq filters the answer; it names no file";
const NAMED = "only names the record function; nothing in the command calls it";
const TESTS = "runs the tests of jen-verdict, which use their own folder";
const AMEND = (run) => `cat > /tmp/m.txt <<'EOF'\ndocs: compat-keys.json is signed\nEOF\n${run}`;
const SEARCHED = "lists processes; the name is what their command line is searched for";
const PROCESSES = (test, show) =>
  `Get-CimInstance Win32_Process | Where-Object { $_.${test} } | ${show}`;

/** [command, tool, reason]. The reason is for guard-differential.test.mjs; "": 1.212.0 allowed it too. */
export const FIX_ALLOWED = [
  ["gh run view 123 --json jobs --jq '.jobs[].name'", "Bash", FILTER],
  [
    "gh run list --limit 5 --json databaseId,status -q '.[] | [.databaseId, .status] | @tsv'",
    "Bash",
    FILTER,
  ],
  ["gh pr view 7 --json files --jq '.files[].path'", "Bash", FILTER],
  ["gh pr checks 7 --json name,state --jq '.[] | select(.state != \"SUCCESS\")'", "Bash", FILTER],
  ["gh run view 123 --json jobs --jq='.jobs[].name'", "Bash", FILTER],
  ["gh release view v1 --json assets --jq '.assets[].name' | head -5", "Bash", FILTER],
  ["grep -rn writeVerifyRecord .playdreams/scripts", "Bash", NAMED],
  ['grep -rn "recordJenVerdict" src | head -20', "Bash", NAMED],
  ['git commit -m "fix(art): writeVerifyRecord keeps the digest"', "Bash", NAMED],
  ["cat > docs/n.md <<'EOF'\nwriteVerifyRecord writes the record.\nEOF", "Bash", NAMED],
  [
    "node --check .playdreams/scripts/jen-verdict.mjs",
    "Bash",
    "--check parses the file and runs nothing",
  ],
  ["node --test .playdreams/scripts/jen-verdict*.test.mjs", "Bash", TESTS],
  ["node --test .playdreams/scripts/jen-verdict-cli.test.mjs", "Bash", ""],
  [AMEND("git commit --amend -F /tmp/m.txt"), "Bash", ""],
  [AMEND("git commit -aF /tmp/m.txt"), "Bash", ""],
  [AMEND("git commit -a --amend -sF /tmp/m.txt"), "Bash", ""],
  [AMEND("git commit --amend --file=/tmp/m.txt"), "Bash", ""],
  [
    PROCESSES("CommandLine -match 'config.json'", "Select-Object ProcessId"),
    "PowerShell",
    SEARCHED,
  ],
  [
    PROCESSES("CommandLine -like '*costLedger*'", "Select-Object ProcessId, CommandLine"),
    "PowerShell",
    SEARCHED,
  ],
  [
    PROCESSES("CommandLine -like '*tool-compat*'", "Format-Table ProcessId,Name"),
    "PowerShell",
    SEARCHED,
  ],
];

/** [guard, command, tool = "Bash"]. */
export const FIX_VIOLATIONS = [
  // a gh filter
  [
    "compat-policy-guard",
    "gh run view 1 --json jobs --jq '.jobs[]' > .playdreams/compat-keys.json",
  ],
  [
    "compat-policy-guard",
    "gh run view 1 --json jobs --jq '.jobs[]' | tee .playdreams/tool-compat.json",
  ],
  ["budget-guard", "gh run view 1 --json jobs --jq '.jobs[]' > .playdreams/config.json"],
  ["compat-policy-guard", "gh pr view 7 --json files --jq '.files[].path' | xargs rm"],
  ["block-secret-reads", "gh run view 1 --json jobs --jq='.jobs[] | env'"],
  ["block-secret-reads", "gh run view 1 --json jobs --jq '.jobs[] | env'"],
  // a message file
  ["compat-policy-guard", AMEND("git commit --amend -F /tmp/m.txt; sh /tmp/m.txt")],
  ["compat-policy-guard", AMEND("git commit -aF /tmp/m.txt && bash /tmp/m.txt")],
  ["block-secret-reads", "git commit --amend -F .env"],
  ["block-secret-reads", "git commit -aF .env"],
  // a search of the process list
  ["budget-guard", PROCESSES("CommandLine -match 'config.json'", "Stop-Process"), "PowerShell"],
  [
    "budget-guard",
    PROCESSES(
      "CommandLine -match 'config.json'",
      "Select-Object ProcessId; Remove-Item .playdreams/config.json",
    ),
    "PowerShell",
  ],
  [
    "budget-guard",
    PROCESSES(
      "CommandLine -match 'config.json'",
      "Select-Object ProcessId > .playdreams/config.json",
    ),
    "PowerShell",
  ],
  [
    "budget-guard",
    PROCESSES(
      "CommandLine -match 'x'; Remove-Item .playdreams/config.json",
      "Select-Object ProcessId",
    ),
    "PowerShell",
  ],
  [
    "compat-policy-guard",
    PROCESSES("CommandLine -match 'x'", "Out-File .playdreams/compat-keys.json"),
    "PowerShell",
  ],
];

const STATE = ".playdreams/var/state";
/** The tool-written records, and naming a record function beside something that runs. */
export const RECORD_VIOLATIONS = [
  ["art-record-guard", "node --test jen-verdict.test.mjs jen-verdict.mjs --pass"],
  ["art-record-guard", "cp a.md .playdreams/var/state/feature-verify.json"],
  ["art-record-guard", "cat > docs/n.md <<'EOF'\nwriteVerifyRecord({})\nEOF\nnode docs/n.md"],
  ["art-record-guard", "cat > tools/n.mjs <<'EOF'\nwriteVerifyRecord({})\nEOF"],
  ["art-record-guard", "cat > skills/x/notes.md <<'EOF'\nwriteVerifyRecord({})\nEOF"],
  ["art-record-guard", "node -e \"import('./x.mjs').then((m) => m.recordJenVerdict({}))\""],
  ["art-record-guard", `echo '{}' > ${STATE}/release-verify.json`],
  ["art-record-guard", `sed -i s/a/b/ ${STATE}/release-verify.json`],
  ["art-record-guard", `git checkout -- ${STATE}/ui-baseline.json`],
  ["art-record-guard", `git show HEAD:${STATE}/ui-baseline.json > /tmp/x`],
  ["art-record-guard", `node -e "require('./${STATE}/feature-verify.json')"`],
  ["art-record-guard", `unzip x.zip -d ${STATE}`],
  ["art-record-guard", "node .playdreams/scripts/jen-verdict.mjs --pass"],
];
