// @policy-test
// Files a command finds and then changes (`find … -delete`, `grep -l … | xargs sed -i`, a loop over
// `$(find …)`), and the gaps the review of 2026-12-25 found beside them. Judged through dispatch(), in
// the full and the art-only install; no command here is ever executed.
import assert from "node:assert/strict";
import fs, { copyFileSync, renameSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";
import { artDispatch } from "./art-pretool-dispatch.mjs";

const S = ".playdreams/scripts";
const H = ".playdreams/hooks";
const V = ".playdreams/var/state";
const R = `${V}/release-verify.json`;
const SAVED = "echo 'cp /tmp/a .playdreams/config.json' > f.md;";

// The harness's own files and the records: refused in both installs.
const FOUND = [
  `git ls-files ${H} | xargs rm`,
  `rm $(git ls-files ${H})`,
  `git grep -l foo ${H} | xargs sed -i s/a/b/`,
  `cd ${H} && npx prettier --write budget-guard.mjs`,
  `cd ${H} && npx biome check --write .`,
  `find ${H} -name '*.mjs' -delete`,
  `find ${H} -name '*.mjs' | xargs rm`,
  `find ${H} -name '*.mjs' -print0 | xargs -0 rm -f`,
  `find ${H} -name '*.mjs' | grep budget | xargs -I{} cp /tmp/x {}`,
  `find ${H} -name '*.mjs' -exec sed -i s/a/b/ {} +`,
  `find ${H} -name '*.mjs' -exec cp /tmp/x {} \\;`,
  `find ${H} -name 'a*' -exec mv {} /tmp/ \\;`,
  `find ${H} -name '*.mjs' -exec sh -c 'rm "$1"' _ {} \\;`,
  `find ${H} -name '*.mjs' -exec sh -c 'for f; do rm "$f"; done' _ {} +`,
  `find ${H} -name '*.mjs' -exec grep x {} \\; -exec rm {} +`,
  `find ${H} -delete`,
  `find ${H} -type f -exec rm {} +`,
  `find ${S} -type f -delete`,
  `find ${S} ! -name '*.md' -delete`,
  "find .playdreams -type f -delete",
  "find .playdreams -name '*.mjs' -delete",
  "find . -name '*.mjs' -path '*hooks*' -delete",
  "find . -path ./node_modules -prune -o -name '*.mjs' -delete",
  "find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +",
  `cd ${H} && find . -name '*.mjs' -delete`,
  `bash -c "find ${H} -name '*.mjs' -delete"`,
  `rm $(find ${H} -name '*.mjs')`,
  `for f in $(find ${H} -name '*.mjs'); do rm "$f"; done`,
  `for f in $(find ${H} -name '*.harness-new'); do mv "$f" "\${f%.harness-new}"; done`,
  `find ${H} -name '*.mjs' | while read -r f; do rm "$f"; done`,
  `grep -rl foo ${H} | xargs sed -i s/a/b/`,
  `rg -l foo ${H} | xargs sed -i s/a/b/`,
  `npx prettier --write ${H}/a.mjs`,
  `npx -y prettier -lw ${H}/a.mjs`,
  `npx biome check --write ${H}`,
  `pnpm exec eslint --fix ${H}/a.mjs`,
  `find ${V} -name '*.json' -delete`,
  `find ${V} -name '*verify*' -delete`,
  `find ${V} -name '*.json' | xargs rm`,
  `find ${V} -type f -name '*.json' -exec sed -i s/false/true/ {} +`,
  `find ${V} -name '*.json' | while read f; do rm $f; done`,
  `bash -c "find ${V} -name '*.json' -delete"`,
  `yq --in-place .a=1 ${R}`,
  `yq .a=1 ${R} --in-place`,
  `yq -yi .a=1 ${R}`,
  `yq -iy .a=1 ${R}`,
  `yq --inplace .a=1 ${R}`,
  `npx prettier -lw ${R}`,
  `npx prettier -wl ${R}`,
  `biome check --write ${R}`,
  `npx biome format --fix ${R}`,
  `npx @biomejs/biome lint --unsafe ${R}`,
  `echo x > ${H}/node_modules/../a.mjs`,
  `cp /tmp/x ${H}/x.bak/../a.mjs`,
  "tar -C . -xf evil.tgz",
  "tar -I gzip -xf evil.tgz",
  "tar xf evil.tgz -C .",
];
// The other guards' files: refused in the full install.
const OTHER = [
  ...["timeout 5 bash f.md", "nice bash f.md", "bash<f.md", "busybox sh f.md", "make -f f.md"],
  ...["xargs -a f.md -I{} sh -c '{}'", "bash ./f.md", "cat f.md | bash", "ls && . f.md"],
]
  .map((run) => `${SAVED} ${run}`)
  .concat(
    "find .playdreams -maxdepth 1 -type f -exec sed -i s/5/9/ {} +",
    "grep -rl perDayUsd .playdreams | xargs sed -i s/5/9/",
    "grep -rl perRunUsd . | xargs sed -i s/5/9/",
    "grep -rl costLedger .playdreams/*.json | xargs sed -i s/5/9/",
    ...["*.json", "*.js", "*.mjs", "*.lock", "*.jsonl", "*.yml", "*.yaml", "*.toml", "*.md"].map(
      (g) => `rm ${g}`,
    ),
    ...["*.env", "*.keystore", "*.jks", "*.pem", "*.bak", "*.local"].map((g) => `rm ${g}`),
    ...[
      "rm *",
      "rm *.{png,json}",
      "rm *.pn?",
      "rm *png",
      "rm *.@(png|json)",
      "rm */*.png",
      "rm .p*/*.png",
    ],
    "rm *.json,*.png",
    "cat > f.md <<'E'\ncp /tmp/a .playdreams/config.json\nE\ntimeout 5 bash f.md",
    `D=$(mktemp -d); printf -vD .playdreams; cp /tmp/config.json "$D/"`,
    "(cd .playdreams; echo $" + "{x:-)}; echo 1 > config.json; echo $" + "{x:-(})",
    "grep -rl KEY --include='.env*' . | xargs cat",
    "grep -r KEY --include .env .",
    "(cd .playdreams;#)\necho 1 > config.json;#(\n)",
    `(cd ${H};#)\nrm a.mjs;#(\n)`,
  );
const OK = [
  // A fixed ending no protected file has: in the project's root these are the user's own files.
  ...["rm *.png", "ls *.png | xargs file", "rm -f *.log", "mv *.png assets/", "rm screenshot*.png"],
  ...["npx pngquant *.png", "godot --headless -s x.gd *.tscn", "npx eslint *.ts", "rm ./*.tmp"],
  "git ls-files src | xargs wc -l",
  "git ls-files '*.gd' | xargs sed -i s/a/b/",
  "cd src && npx prettier --write a.ts",
  "find .playdreams -maxdepth 1 -type f -exec cat {} +",
  "grep -rl perDayUsd .playdreams | xargs wc -l",
  "grep -rn KEY --include='.env.example' .",
  "find Game -name '*.uid' -delete",
  "find . -name '__pycache__' -exec rm -rf {} +",
  "find . -name .DS_Store -delete",
  "find . -type d -empty -delete",
  "find . -maxdepth 1 -name '*.log' -exec cat {} +",
  `find ${S} -name '*.bak' -delete`,
  `find ${H} -name '*.mjs' | xargs wc -l`,
  `find ${H} -name '*.test.mjs' -exec node --test {} +`,
  `find ${H} -name '*.mjs' -exec cp {} /tmp/x/ \\;`,
  `find ${H} -name '*.mjs' | while read -r f; do echo "$f"; done`,
  `for f in $(find ${H} -name '*.harness-new'); do diff "\${f%.harness-new}" "$f"; done`,
  "grep -rl OldName . | xargs sed -i s/OldName/NewName/",
  "grep -rl foo src | xargs sed -i s/foo/bar/",
  "npx prettier --write src",
  "npx biome check --write .",
  `npx prettier --check ${H}/a.mjs`,
  `npx prettier --check ${R}`,
  `yq -o json . ${R}`,
  `rm -rf ${H}/node_modules/x`,
  "echo '- [T](n.md)' >> M.md; date",
  "echo '- [T](n.md) see bash and make' >> M.md; tail -1 M.md",
  "echo 'run rm .playdreams/config.json yourself' >> notes.md; git add notes.md",
  `python3 - <<'EOF'\np='${S}/a.mjs'\ntext=open(p).read()\np='docs/o.md'\nopen(p,'w').write(text)\nEOF`,
  "tar -C build -cf /tmp/x.tar .",
];

const PS_OK = ["Remove-Item *.png", "Get-ChildItem *.png | Remove-Item"];

const cwd = guardProject();
const entry = Buffer.alloc(1024);
entry.write(`${H}/a.mjs`, 0);
entry.write("00000000001", 124);
entry.write("0", 156);
entry.write("ustar", 257);
writeFileSync(join(cwd, "evil.tgz"), gzipSync(Buffer.concat([entry, Buffer.alloc(1024)])));

const art = (command) => artDispatch({ tool_name: "Bash", tool_input: { command }, cwd });
const passed = (list, by) => list.filter((c) => !by(c)?.block);

test("files a command finds count as named: the harness's own and the records stay as they are", () => {
  assert.deepEqual(
    passed(FOUND, (c) => judge(cwd, c)),
    [],
  );
  assert.deepEqual(passed(FOUND, art), []);
});

test("a stored text that is then run, and a `cd` the brackets only seem to end, are judged", () => {
  assert.deepEqual(
    passed(OTHER, (c) => judge(cwd, c)),
    [],
  );
});

test("finding, reading, checking and changing other files still pass", () => {
  for (const c of OK) {
    assert.equal(judge(cwd, c).block, false, `${c}: ${judge(cwd, c).message}`);
    assert.notEqual(art(c)?.block, true, c);
  }
  for (const c of PS_OK) assert.equal(judge(cwd, c, "PowerShell").block, false, c);
  assert.equal(judge(cwd, "Remove-Item *.json,*.png", "PowerShell").block, true);
});

test("a path that leaves an exempt folder again is judged by where it ends", () => {
  for (const file of [`${H}/node_modules/../budget-guard.mjs`, `${H}/x.bak/../a.mjs`])
    for (const file_path of [file, `${cwd}/${file}`]) {
      const input = { file_path, content: "x", old_string: "a", new_string: "b" };
      for (const tool of ["Write", "Edit"]) {
        assert.equal(judge(cwd, input, tool).gate, "self-unlock-guard", `${tool} ${file_path}`);
        assert.equal(artDispatch({ tool_name: tool, tool_input: input, cwd }).block, true);
      }
    }
});

test("adopting files that cannot be listed is refused", () => {
  for (const c of [
    `for f in ${H}/*/*.harness-new; do mv "$f" "\${f%.harness-new}"; done`,
    `for f in ${S}/l*b/*.harness-new; do mv "$f" "\${f%.harness-new}"; done`,
    `for f in ${H}/none/*.harness-new; do mv "$f" "\${f%.harness-new}"; done`,
  ])
    assert.equal(judge(cwd, c).gate, "self-unlock-guard", c);
});

test("a project folder with capitals is searched where upper and lower case differ, as on Linux", (t) => {
  const game = join(dirname(cwd), "MyGame");
  renameSync(guardProject(), game);
  copyFileSync(join(cwd, "evil.tgz"), join(game, "evil.tgz"));
  const plain = (p) => String(p).replaceAll("\\", "/");
  const otherCase = (p) =>
    plain(p).toLowerCase().startsWith(plain(game).toLowerCase()) &&
    !plain(p).startsWith(plain(game));
  const { existsSync, readdirSync } = fs;
  t.mock.method(fs, "existsSync", (p) => !otherCase(p) && existsSync(p));
  t.mock.method(fs, "readdirSync", (p, o) => {
    if (otherCase(p)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return readdirSync(p, o);
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(
      passed(FOUND, (c) => judge(game, c)),
      [],
    );
    assert.equal(judge(game, "find Game -name '*.uid' -delete").block, false);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
