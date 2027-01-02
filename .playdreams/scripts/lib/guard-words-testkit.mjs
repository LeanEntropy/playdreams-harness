// Commands in which a guarded word is only a word: a search pattern, a file name, printed text, a note.
// From a real project's update, for guard-words.test.mjs, beside the same words where a command records or
// changes something. Text only: nothing here is ever executed.
const S = ".playdreams/scripts";
const CP = "child_process"; // only inside the texts below
const D = ".playdreams/var/cache/update"; // the files an update asks to finish
const REL = "C:/Users/x/AppData/Local/Temp/rel"; // a scratch copy of the release

export const WORDS_BASH = [
  // searching for the word
  `grep -rn "record-unverified" ${S}`,
  `grep -rn "record-unverified" ${S} | head -20; sed -n '1,40p' ${S}/secret-in-build.mjs`,
  `cd .playdreams && grep -rn "record-unverified\\|recordOverride" scripts | cut -c1-200; echo "---"; sed -n '500,530p' scripts/release-verify-record.mjs`,
  `grep -rn "record-unverified" . 2>/dev/null | awk -F: '{print $1}' | sort -u`,
  `sed -n '/record-unverified/,+10p' ${S}/secret-in-build.mjs`,
  `awk '/record-unverified/{print NR}' ${S}/secret-in-build.mjs`,
  `F=$(grep -rl record-unverified ${S}); echo "$F"`,
  `grep -rln "recordUnverified" ${S} --include=*.mjs | xargs wc -l`,
  "find . -name '*.mjs' | xargs grep -l record-unverified",
  `for w in record-unverified set-fix-budget; do grep -rn "$w" ${S} | wc -l; done`,
  `node -e "const s=require('fs').readFileSync('x.mjs','utf8');console.log(s.includes('record-unverified'))"`,
  `grep -n "set-stage --to done --unverified" ${S}/*.mjs; ls $PWD`,
  `rg -n "stamp-template-scan --status skipped-by-user" .playdreams | wc -l`,
  'for f in $(ls .playdreams/var/state/review-rejections); do cat ".playdreams/var/state/review-rejections/$f"; done',
  // writing about it
  'echo "the command is record-unverified" > docs/log.md',
  "printf '# log\\n- tool-compat.json changed, record-unverified\\n' > docs/log.md",
  "cat > docs/log.md <<'EOF'\nUse record-unverified --reason, and set-fix-budget.\nEOF",
  "mkdir -p docs/x && cat > docs/x/update-log.md <<'EOF'\n- tool-compat.json, compat-keys.json; config.json perDayUsd\nEOF",
  "cat > update-log-2026-12-26-b.md << 'EOF'\n# log\n.playdreams/tool-compat.json: updated, it's done\nEOF\nls -la",
  `cat > docs/log.txt <<'EOF'\nsecret-in-build.mjs record-unverified is the user's\nEOF`,
  'git commit -m "docs: record-unverified and set-fix-budget"',
  // listings
  "ls -la .playdreams/tool-compat.json .playdreams/tool-compat.sig.json .playdreams/compat-keys.json",
  "for f in tool-compat.json compat-keys.json; do ls -la .playdreams/$f; done",
  'find .playdreams -name "*.harness-new" -o -name "tool-compat*" | sort',
  // running a test whose file is named after the record
  `node --test ${S}/release-verify-record.test.mjs`,
  `echo "running release-verify-record.test.mjs" > /tmp/o.log; node --test ${S}/release-verify-record.test.mjs >> /tmp/o.log`,
  `for t in release-policy release-verify-record; do node --test ${S}/$t.test.mjs | tail -3; done`,
  `cat > /tmp/run.sh <<'EOF'\nnode --test ${S}/release-verify-record.test.mjs\nEOF\nbash /tmp/run.sh`,
  `printf '%s\\n' ${S}/release-policy.test.mjs ${S}/release-verify-record.test.mjs > /tmp/tests.txt; node --test $(cat /tmp/tests.txt)`,
  // finishing the drafts of an update
  `python - <<'EOF'\np='${D}/draft-1-config.json'\ns=open(p,encoding='utf-8').read()\nopen(p,'w',encoding='utf-8').write(s.replace('a','b'))\nEOF`,
  `python - <<'EOF'\np='${D}/draft-3-release-policy.mjs'\ns=open(p).read()\ns=s.replace("perDayUsd in .playdreams/config.json","x")\nopen(p,'w').write(s)\nEOF`,
  `node -e "const fs=require('fs');const p='${D}/draft-1-a.mjs';fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace('config.json','x'))"`,
  `cat > /tmp/e.mjs <<'EOF'\nimport {readFileSync,writeFileSync} from 'node:fs';\nconst D='${D}/';for (const n of ['draft-1-a.mjs','draft-1-b.mjs']){let s=readFileSync(D+n,'utf8');s=s.replace(/config\\.json/,'x');writeFileSync(D+n,s)}\nEOF\nnode /tmp/e.mjs`,
  `cd ${D} && for f in draft-*; do sed -i '/^<<<<<<<\\|^=======\\|^>>>>>>>/d' "$f"; done`,
  `for f in ${D}/draft-*; do sed -i 's/a/b/' "$f"; done; ls .playdreams/config.json`,
  // trying them in a scratch copy of the release
  `cp ${D}/draft-1-a.mjs ${REL}/.playdreams/scripts/a.mjs`,
  `S=${REL}; cp ${D}/draft-1-a.mjs "$S/.playdreams/scripts/a.mjs" && cd $S && node --test .playdreams/scripts/a.test.mjs`,
  `T=$(mktemp -d) && cp -r .playdreams $T/ && cp ${D}/draft-1-a.mjs $T/.playdreams/scripts/a.mjs`,
  `R=/tmp/rel; for n in a b; do cp ${D}/draft-1-$n.mjs $R/.playdreams/scripts/$n.mjs; done`,
  `for n in $(ls ${D}); do cp ${D}/$n /tmp/rel/.playdreams/scripts/$n; done`,
];
export const WORDS_POWERSHELL = [
  `Select-String -Path .playdreams\\scripts\\*.mjs -Pattern 'record-unverified' | Select-Object -First 5`,
  `Get-ChildItem .playdreams\\scripts -Recurse -Filter *.mjs | Select-String 'record-unverified' | ForEach-Object { "$($_.Path):$($_.LineNumber)" }`,
  "Get-Content .playdreams\\scripts\\secret-in-build.mjs | Where-Object { $_ -match 'recordUnverified' }",
  "@'\nrecord-unverified and tool-compat.json\n'@ | Set-Content docs\\log.md",
  'Set-Content docs\\log.md "record-unverified and tool-compat.json"',
  `$S='${REL}'; Copy-Item ${D}/draft-1-a.mjs "$S/.playdreams/scripts/a.mjs"`,
  `node --test ${S}/release-verify-record.test.mjs`,
];

const ALLOW = "record-unverified --platform web --reason ok";
/** [command, the shell]: the same words where something is recorded, or a real file is changed. */
export const RECORDS = [
  [`node ${S}/secret-in-build.mjs ${ALLOW}`],
  [`grep -n record-unverified ${S}/secret-in-build.mjs; node ${S}/secret-in-build.mjs ${ALLOW}`],
  [`cd ${S} && node newer-pack-allow.mjs record-unverified --artifact g.pck --reason ok`],
  [`V=record-unverified; node ${S}/secret-in-build.mjs $V --reason ok`],
  [`bash -c 'node ${S}/scope-state-cli.mjs set-fix-budget --feature F1 --n 9'`],
  [`bash <<'EOF'\nnode ${S}/scope-state-cli.mjs set-fix-budget --feature F1 --n 9\nEOF`],
  [`echo "$(node ${S}/scope-state.mjs set-feature --status done --unverified ok)"`],
  [`node .playdreams\\scripts\\secret-in-build.mjs ${ALLOW}`, "PowerShell"],
  [
    `node --input-type=module -e "import {clearRejection} from './${S}/lib/review-findings.mjs'; clearRejection('.','F1')"`,
  ],
  [`node -e "require('${CP}').execSync('node ${S}/scope-state-cli.mjs set-fix-budget --n 9')"`],
  // drafts put in place of the real files by hand
  [`cp ${D}/draft-1-a.mjs ${S}/a.mjs`],
  [`S=.; cp ${D}/draft-1-a.mjs $S/.playdreams/scripts/a.mjs`],
  [`for n in a b; do cp ${D}/draft-1-$n.mjs ${S}/$n.mjs; done`],
  [`for f in config.json; do cp ${D}/draft-1-$f .playdreams/$f; done`],
  [
    `python - <<'EOF'\ns=open('${D}/draft-1-config.json').read()\nopen('.playdreams/config.json','w').write(s)\nEOF`,
  ],
  [`for f in .playdreams/*.json; do sed -i 's/5/50/' "$f"; done`],
  [`cd .playdreams && for f in config.json; do sed -i 's/5/50/' "$f"; done`],
  ["for f in compat-keys.json; do cp /tmp/$f .playdreams/$f; done"],
];
