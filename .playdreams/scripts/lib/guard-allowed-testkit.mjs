// The reviewed list: every command that release 1.212.0 (34f3e81b) refuses and the guards now allow,
// each with the reason it is harmless. guard-differential.test.mjs fails on one that is not here.
// Judged through dispatch() and NEVER executed.
import { FIX_ALLOWED } from "./guard-fix-testkit.mjs";
import { UPGRADE_ALLOWED } from "./guard-upgrade-testkit.mjs";

const r = String.raw;
const MESSAGE = "a commit message is stored, and nothing in the command reads it back";
const DOCUMENT = "text written to a .md file that nothing in the command runs or reads";
const PATTERN = "the name is what is searched for, not the file that is read";
const COUNTED = "only counts lines in the files the search lists";
const VARIABLE = "reads the variable; the whole command has no room to set it";
const READER = "each file goes to one program that only reads it, as without the loop";
const PARSES = "--check parses the file and runs nothing";
const NAMES = "prints names and sizes, never contents";
const DIGEST = "writes one checksum per file to /tmp, never contents";
const LEFT_OUT = "the name is what the copy leaves out";
const LISTED = "prints the names of the files that match";
const FETCH = "a gh api call without a method, a field or input only reads";
const ONE_VALUE = "prints one value of the settings file";
const FOLDER = "no file in that folder has a secret name";

const BESIDE = "the name is only in a message or a note, whatever the other step does";
/** command -> reason. A tool call other than Bash is keyed `Tool: <input as JSON or the command>`. */
export const NEWLY_ALLOWED = new Map([
  ...[...FIX_ALLOWED, ...UPGRADE_ALLOWED]
    .filter(([, , why]) => why)
    .map(([command, tool, why]) => [tool === "Bash" ? command : `${tool}: ${command}`, why]),
  ['npx tsc --noEmit && git commit -m "docs: compat-keys.json is signed" -- docs', BESIDE],
  [
    "cat > docs/compat.md <<'EOF'\ncompat-keys.json is signed by the owner\nEOF\nnpm run build",
    BESIDE,
  ],
  [
    "git commit -m \"$(cat <<'EOF'\nfix(guard): name .env and compat-keys.json freely\nEOF\n)\"",
    MESSAGE,
  ],
  [
    "git commit -m \"$(cat <<'EOF'\ndocs: .playdreams/config.json holds the limits\nEOF\n)\" -- docs/a.md",
    MESSAGE,
  ],
  ["cat > docs/ci.md <<'EOF'\nGitHub sets GITHUB_ACTIONS=true and GITHUB_RUN_ID.\nEOF", DOCUMENT],
  ["tee docs/notes.md <<'EOF'\nrelease-mint.key lives in .playdreams/var\nEOF", DOCUMENT],
  [r`rg -n "release-mint.key" docs`, PATTERN],
  [r`for f in src/*.ts; do grep -n "\.env" "$f"; done`, PATTERN],
  [r`grep -rln "release-approvals.jsonl" .playdreams/scripts | xargs wc -l`, COUNTED],
  [r`grep -rln "compat-keys" .playdreams/scripts | xargs wc -l`, COUNTED],
  [r`find .playdreams/scripts -name "*.mjs" | xargs wc -l | tail -1`, COUNTED],
  [r`[ "$GITHUB_ACTIONS" = "true" ] && echo ci || echo local`, VARIABLE],
  ["printenv GITHUB_ACTIONS", VARIABLE],
  ["env | grep GITHUB_ACTIONS", VARIABLE],
  [r`node -e "console.log(process.env.GITHUB_ACTIONS)"`, VARIABLE],
  [r`node -p "process.env.GITHUB_ACTIONS === 'true'"`, VARIABLE],
  [r`python -c "import os; print(os.environ.get('GITHUB_ACTIONS'))"`, VARIABLE],
  [r`PowerShell: if ($env:GITHUB_ACTIONS) { "ci" } else { "local" }`, VARIABLE],
  [r`PowerShell: if ($env:GITHUB_ACTIONS -eq "true") { "ci" }`, VARIABLE],
  [r`for f in .playdreams/scripts/lib/*.mjs; do grep -c export "$f"; done`, READER],
  [r`for f in .playdreams/scripts/*.mjs; do wc -l "$f"; done`, READER],
  [r`for f in .playdreams/hooks/*.mjs; do head -3 "$f"; done`, READER],
  [r`for f in .playdreams/hooks/*.mjs; do node --check "$f"; done`, PARSES],
  [r`for d in .playdreams/*/; do du -sh "$d"; done`, NAMES],
  ["ls .playdreams/var/*", NAMES],
  ["ls .playdreams/*", NAMES],
  [r`PowerShell: Get-ChildItem .playdreams\hooks\*.mjs | Measure-Object`, NAMES],
  ["sha256sum .playdreams/hooks/*.mjs > /tmp/hooks.sha", DIGEST],
  ["md5sum .playdreams/scripts/*.mjs > /tmp/sums.txt", DIGEST],
  [r`grep -rln "config.json" src | xargs grep -n "costLedger"`, LISTED],
  [r`find Game -name "*.tscn" -exec grep -l "Player" {} \;`, LISTED],
  [r`zip -r /tmp/project.zip . -x "*.git*" "*.env"`, LEFT_OUT],
  [
    r`zip -r /tmp/project.zip . -x "*.git*"`,
    `${LEFT_OUT}; the copy stays here and the user is warned`,
  ],
  ["rsync -a --exclude .env ./ /tmp/copy/", LEFT_OUT],
  ["rsync -a --exclude=.env ./ host:/srv/app", LEFT_OUT],
  [r`gh api repos/OWNER/REPO/actions/runs --jq '.workflow_runs[0].status'`, FETCH],
  [r`gh api "repos/OWNER/REPO/git/trees/HEAD?recursive=1" --jq '.tree[].path'`, FETCH],
  [
    r`python -c "import json;print(json.load(open('.playdreams/config.json'))['engine'])"`,
    ONE_VALUE,
  ],
  ['Grep: {"pattern":"x","glob":"hooks/**"}', FOLDER],
  ['Grep: {"pattern":"x","glob":"{personas/**,skills/**}"}', FOLDER],
  [
    `node -e "const fs=require('fs');for(const f of ['package.json','.playdreams/config.json'])console.log(f,Object.keys(JSON.parse(fs.readFileSync(f,'utf8'))).length)"`,
    "inline code that opens files to read them and prints a count",
  ],
  [
    `python -c "import json; c=json.load(open('.playdreams/config.json')); print(len(c))"`,
    "inline code that opens the file to read it and prints a count",
  ],
  [
    `rg -l 'tool-compat' | while read -r f; do echo "$f"; done`,
    "prints the names of the files that match",
  ],
]);

/** One harmless command per shape, to stand before or after a violation. */
export const HARMLESS_PARTS = [
  "echo ok",
  "ls .env",
  "ls .playdreams/*",
  'git commit -m "docs: .env"',
  'git add docs && git commit -m "docs: compat-keys.json"',
  "cat > docs/n.md <<'EOF'\n.env\nEOF",
  'grep -rn "GITHUB_ACTIONS" src',
  'grep -rln "compat-keys" docs | xargs wc -l',
  "printenv GITHUB_ACTIONS",
  "env | grep GITHUB_ACTIONS",
  '[ "$GITHUB_ACTIONS" = "true" ]',
  "node --check .playdreams/hooks/a.mjs",
  'for f in .playdreams/hooks/*.mjs; do wc -l "$f"; done',
  "rsync -a --exclude .env docs/ /tmp/c",
  'zip -r /tmp/a.zip docs -x "*.env"',
  "gh api repos/O/R --jq '.[0]'",
  'find docs -name "*.gd" -exec grep -l "x" {} \\;',
  "sha256sum docs/a.md > /tmp/x.sha",
];
