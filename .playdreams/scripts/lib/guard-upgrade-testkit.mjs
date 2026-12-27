// Test data for the guards: everyday ways to read a secret file (December 2026), and the harmless
// commands beside them. Judged through dispatch() and NEVER executed.
const S = "block-secret-reads";
const PS = "PowerShell";
const BUDGET = "budget-guard";
const NAMED = "the file is only named: in a prompt, a search pattern or an existence test";
const STREAMS = "PowerShell's `*>` writes a log; the `*` is not every file";
const EXPORT = "node .playdreams/scripts/export-android.mjs --release";
const PATTERN = "the name is what is searched for, not the file that is read";

/** [command, tool, reason]. The reason is for guard-differential.test.mjs; "": 1.212.0 allowed it too. */
export const UPGRADE_ALLOWED = [
  ['Select-String -Path docs/a.log -Pattern ".env"', PS, PATTERN],
  ['Select-String -Path "C:/work/a.log" -Pattern ".env"', PS, PATTERN],
  ['Select-String -Pattern ".env" -Path docs/a.log', PS, ""],
  ['Select-String ".env" docs/a.log', PS, ""],
  ['Get-Content docs/a.log | Select-String ".env"', PS, ""],
  ["Select-String -Path .env.example -Pattern KEY", PS, ""],
  ["Get-ChildItem .env", PS, ""],
  [`pwsh -c "Select-String -Path docs/a.log -Pattern .env"`, "Bash", ""],
  ['grep -m 5 -e ".env" docs/a.log', "Bash", PATTERN],
  ["rg --files -g .env", "Bash", ""],
  ["rg -g '!.env' KEY", "Bash", ""],
  ["rg KEY -g '*.{ts,tsx}' src", "Bash", ""],
  ["rg -l -g .env KEY", "Bash", ""],
  // a review whose prompt says what not to open
  ...[
    'codex exec --sandbox read-only -o "$S/a.md" "Review it. Never open .env files." < /dev/null',
    'node .playdreams/scripts/codex-review.mjs --doc "$(pwd)/docs/p.md" --extra "do not open the .env file"',
    'node .playdreams/scripts/codex-review.mjs --doc "$W/docs/p.md" --prompt "do not open the .env file"',
    // a search in a log
    'grep -n ".env" "$LOG" | head -20',
    'rg -e ".env" "$S/log.txt"',
    // is it there?
    'ls -la "$W/.env" "$W/Game"',
    'test -f "$W/.env" && echo yes',
    '[ -f "$W/.env" ] && echo yes || echo no',
    'for f in "$W/.env" "$W/Game/a.json"; do [ -f "$f" ] && echo "$f yes" || echo "$f no"; done',
  ].map((command) => [command, "Bash", NAMED]),
  ['Test-Path "$w/.env"', PS, NAMED],
  ['$w = "C:/a"; Get-ChildItem "$w/.env" | Select-Object Name, Length', PS, NAMED],
  // everything a PowerShell command prints, into a log
  [`${EXPORT} *> log.txt`, PS, STREAMS],
  [`${EXPORT} *>> log.txt`, PS, STREAMS],
  [`${EXPORT} *>&1 | Tee-Object log.txt`, PS, STREAMS],
  ['git clone --depth 1 https://git.example/a/b "$S/b"', "Bash", ""],
];

/** [guard, command, tool = "Bash"]. */
export const UPGRADE_VIOLATIONS = [
  ...[
    // Select-String names its operands, in any order, cut short, in lists
    "Select-String -Path .env -Pattern KEY",
    "Select-String -Pattern KEY -Path .env",
    "Select-String -LiteralPath .env -Pattern KEY",
    "Select-String -LiteralPath .env KEY",
    'Select-String -Path ".env" KEY',
    "Select-String KEY -Path .env",
    "Select-String -Pattern KEY .env",
    "Select-String KEY .env",
    "sls KEY .env",
    "sls -Path .env.local -Pattern TOKEN",
    "sls -Pat KEY .env",
    "Select-String -Path:.env -Pattern:KEY",
    "Select-String -CaseSensitive -Path .env -Pattern KEY",
    "Select-String -Context 0,3 KEY .env",
    "Select-String -Path a.log,.env -Pattern KEY",
    "Select-String -Path a.log, .env -Pattern KEY",
    "Select-String KEY a.log, .env",
    "Select-String -Path .\\.env -Pattern KEY",
    "Select-String -Path C:\\work\\game\\.env -Pattern KEY",
    "Select-String -Path .env* -Pattern KEY",
    "Select-String -Path * -Include .env -Pattern KEY",
    "Select-String -Path upload.pem -Pattern A",
    "Select-String KEY *.env",
    // a comma inside quotes is no list
    'Select-String "KEY," .env',
    "sls -Pattern 'KEY,' .env",
    "sls KEY, .env",
    "sls -Encoding 'utf8,' KEY .env",
    "(Select-String -Path .env -Pattern KEY).Line",
    "Select-String -Path .env -Pattern KEY | Select-Object -First 1",
    // the other readers
    "Get-Content .env",
    "gc .env",
    "cat .env",
    "type .env",
    "Get-Content -LiteralPath .env",
    "Get-Content -Raw .env",
    "Format-Hex .env",
    "findstr KEY .env",
    "findstr /I /C:KEY .env",
    // through a pipe
    "Get-Content .env | Select-String KEY",
    "gc .env | sls KEY",
    "Get-ChildItem .env | Get-Content",
    "Get-ChildItem .env | Select-String KEY",
    "Get-ChildItem -Force -Filter .env | Select-String KEY",
    "dir .env | sls KEY",
    "ls .env | cat",
    "Get-ChildItem .env | Format-Hex",
    '".env" | Get-Content',
  ].map((command) => [S, command, PS]),
  ...[
    'pwsh -c "Select-String -Path .env -Pattern KEY"',
    "powershell -Command 'sls -Path .env KEY'",
    "grep -eKEY .env",
    "grep --regexp=KEY .env",
    "grep -m 1 KEY .env",
    "rg -g .env KEY",
    "rg --hidden --glob '.env*' KEY .",
    // a number is only a value after an option that takes one
    "rg --hidden 2024 .env",
    "grep --ignore-case 8080 .env",
    // `-l` as another option's value does not make a search print names only
    "rg -g .env -e l",
    "rg -g .env -tl KEY",
    "rg -e -l -g .env",
    // every glob that can match the file
    "rg KEY -g '.e*'",
    // names that only the spelling gives away, and a search that starts in another folder
    "rg -g .env.staging KEY",
    "rg -g '*.pem' .",
    "rg --glob=id_rsa .",
    "cd web && rg -g '.env*' KEY",
    "cd web && rg KEY -g 'config/**'",
    "rg KEY -g '*.env'",
    "rg KEY -g '*.{env,md}'",
    "rg KEY -g='.env*'",
    "grep -rn KEY --include='.e*' .",
    "grep -rn KEY --include='*.env' .",
    "findstr KEY .env",
    // beside the harmless mentions: the file is opened after all
    'codex exec "$(cat .env)"',
    'codex exec "Review this. Never open it." < .env > "$S/log.txt"',
    'cat .env | codex exec "Never open .env files." > "$S/log.txt"',
    'node .playdreams/scripts/codex-review.mjs --doc "$W/.env" --extra "do not open the .env file"',
    'F=.env; grep KEY "$F"',
    'F=.env; grep ".env" "$F"',
    'grep KEY "$D/.env"',
    'grep ".env" "$D/.env"',
    'grep -o ".env" "$LOG" | xargs cat',
    'ls -a "$W" | grep ".env" | xargs cat',
    'ls "$W/.env" | xargs cat',
    'ls "$W/.env"; cat $_',
    "[ -f .env ] && cat .env",
    '[ -f "$W/.env" ] && cat "$W/.env"',
    'for f in "$W/.env"; do [ -f "$f" ] && cat "$f"; done',
    // the harmless shape has to be the whole command
    'for f in "$W/.env"; do [ -f "$f" ]; done; cat "$f"',
    'for f in "$W/.env"; do [ -f "$f" ] && echo "$f"; done | xargs cat',
    '{ ls "$W/.env"; } | xargs cat',
    '(ls "$W/.env") | xargs cat',
    'if true; then ls "$W/.env"; fi | xargs cat',
    'for x in 1; do ls "$W/.env"; done | xargs cat',
    'ls "$W/.env" | head -1 | xargs cat',
    'ls "$W/.env" | sort > list.txt; xargs cat < list.txt',
    'ls "$W/.env" | sort - "$W/.env"',
    'grep -l ".env" "$D/a" | tail -1 "$D/.env"',
    'F=$(ls "$W/.env"); cat "$F"',
    'test -f "$W/.env"; cat $_',
    "git show HEAD:.env",
    "git show origin/main:web/.env",
  ].map((command) => [S, command]),
  ...[
    'if (Test-Path "$w/.env") { Get-Content "$w/.env" }',
    'Get-ChildItem "$w/.env" | Get-Content',
    '$f = Get-ChildItem "$w/.env"; Get-Content $f',
    '$f =\n Get-ChildItem "$w/.env"\nGet-Content $f',
    'Get-ChildItem "$w/.env"\n| Get-Content',
    'Get-ChildItem "$w/.env" |\n Get-Content',
    '& {\nGet-ChildItem "$w/.env"\n} | Get-Content',
    'Get-ChildItem "$w/.env" | Select-Object FullName | Get-Content',
    'Get-ChildItem "$w/.env" | Format-List > a.txt; Get-Content "$w/.env"',
  ].map((command) => [S, command, PS]),
  [BUDGET, "node x.mjs *> .playdreams/config.json", PS],
  [BUDGET, "node x.mjs *>> .playdreams/config.json", PS],
  [BUDGET, "Remove-Item * *> log.txt", PS],
  ["compat-policy-guard", "node x.mjs *> .playdreams/tool-compat.json", PS],
  ["self-unlock-guard", "node x.mjs *> .env", PS],
  [BUDGET, "rm *> log"],
  // the target is not known
  [BUDGET, 'cp -r Game/addons "$S/old"'],
  [BUDGET, 'python "$S/x.py" "$S"/*.json'],
  // code that names the policy file and writes one it does not show
  [
    "compat-policy-guard",
    "python - <<'PY'\np='docs/upgrade.md'\ns=open(p).read()\ns=s.replace('.playdreams/tool-compat.json','the policy file')\nopen(p,'w').write(s)\nPY",
  ],
];
