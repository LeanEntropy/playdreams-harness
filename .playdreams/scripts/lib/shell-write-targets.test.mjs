// shell-write-targets: what a command WRITES (targets) and what it hands to a command whose writes
// cannot be seen (suspects) — never what it merely mentions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hasGlob, treeHits } from "./shell-copy-targets.mjs";
import { shellWriteTargets } from "./shell-write-targets.mjs";

const t = (c) => shellWriteTargets(c).targets;
const s = (c) => shellWriteTargets(c).suspects;

test("write verbs yield their targets", () => {
  assert.deepEqual(t("echo x > a.txt"), ["a.txt"]);
  assert.deepEqual(t("sed -i 's/a/b/' f1 f2"), ["f1", "f2"]);
  assert.deepEqual(t("sed -i.bak -e s/a/b/ f"), ["f"]);
  assert.deepEqual(t("perl -pi -e 's/a/b/' f"), ["f"]);
  assert.deepEqual(t("jq -i '.a=1' f.json"), ["f.json"]);
  assert.deepEqual(t("tee -a log.txt"), ["log.txt"]);
  assert.deepEqual(t("cp -r src dst"), ["dst", "dst/src"]);
  assert.deepEqual(t("mv a b"), ["a", "b", "b/a"]);
  assert.deepEqual(t("Copy-Item -Path a -Destination b"), ["b", "b/a"]);
  assert.deepEqual(t("rm -rf x y"), ["x", "y"]);
  assert.deepEqual(t("dd if=a of=b"), ["b"]);
  assert.deepEqual(t("git checkout HEAD -- f"), ["HEAD", "f"]);
  assert.deepEqual(t("Set-Content -Path f -Value v"), ["f"]);
});

test("git diff-family output options write only their values before the path separator", () => {
  assert.deepEqual(t("git diff --no-index --output=out a b"), ["out"]);
  assert.deepEqual(t("git -c key=value log -p --output 'my patch' -- src"), ["my patch"]);
  assert.deepEqual(t("git format-patch -1 --output=out"), ["out"]);
  assert.deepEqual(t("git diff -- --output=src"), []);
});

test("substitutions, process substitution and shell -c strings are recursed", () => {
  assert.deepEqual(t("cat $(rm a)"), ["a"]);
  assert.deepEqual(t("cat `cp x y`"), ["y", "y/x"]);
  assert.deepEqual(t("diff a <(tee b)"), ["b"]);
  assert.deepEqual(t("gc (Set-Content f x)"), ["f"]);
  assert.deepEqual(t(`bash -c "touch f"`), ["f"]);
  assert.deepEqual(t(`pwsh -NoProfile -Command "Remove-Item f"`), ["f"]);
});

test("readers, patterns and heredoc bodies are never targets or suspects", () => {
  for (const c of [
    "cat a b | head -5",
    "grep -rn 'x.json' dir 2>/dev/null",
    "find . -name '*.json'",
    "git show HEAD:a.json",
    "git log -- a.json",
    "sed -n 1,5p a.json",
    "jq .x a.json",
    "awk '{print $1}' a.json",
  ]) {
    assert.deepEqual(
      t(c).filter((p) => p !== "/dev/null"),
      [],
      c,
    );
    assert.deepEqual(s(c), [], c);
  }
  assert.deepEqual(t("cat > out.md <<'EOF'\nrm secret.json\nEOF"), ["out.md"]);
  assert.deepEqual(s("cat > out.md <<'EOF'\nrm secret.json\nEOF"), []);
});

test("unseeable writers make their operands suspects", () => {
  assert.deepEqual(s("python fix.py a.json"), ["fix.py", "a.json"]);
  assert.deepEqual(s("node x.mjs --out=a.json"), ["x.mjs", "a.json"]);
  assert.ok(s("find . -name a.json -delete").includes("a.json"));
  assert.ok(s(`awk '{print > "a.json"}' b`).includes("a.json"));
  assert.ok(s(`perl -e 'open(F,">a.json")'`).includes("a.json"));
  // M3: inline code that can write keeps its literals as suspects; read-only code names none.
  assert.ok(s(`node -e "require('fs').writeFileSync('a.json','')"`).includes("a.json"));
  assert.deepEqual(s("node -e \"console.log('a.json')\""), []);
});

test("pipes into a writer make upstream operands suspects; readers downstream do not", () => {
  assert.deepEqual(s("echo a.json | xargs cp x"), ["cp", "x", "a.json"]);
  assert.deepEqual(s("grep -l x a.json | head"), []);
  assert.deepEqual(t("sort -o out.txt in.txt"), ["out.txt"]);
  assert.deepEqual(t("uniq in.txt out.txt"), ["out.txt"]);
  assert.deepEqual(t("sed -n 'w out.txt' in.txt"), ["out.txt"]);
});

test("targets are re-anchored through cd; untrackable directories set dirLost", () => {
  const r = shellWriteTargets("cd a; cd ../b && Push-Location c; touch f");
  assert.deepEqual(r.targets, ["a/../b/c/f"]);
  assert.equal(r.changesDir, true);
  assert.equal(r.dirLost, false);
  assert.equal(shellWriteTargets("cd $X; touch f").dirLost, true);
  assert.equal(shellWriteTargets("(cd x); touch f").dirLost, true);
  assert.equal(shellWriteTargets("touch f").changesDir, false);
});

test("every write-capable inline script is uncertain; read-only code and readers are not", () => {
  const u = (c) => shellWriteTargets(c).uncertain;
  for (const c of [
    `node -e "require('fs').writeFileSync('x','')"`,
    `python -c "import os; os.system('x')"`,
    `perl -e 'unlink "x"'`,
    `ruby -e 'File.write("x", "")'`,
    `deno eval "console.log(1)"`,
    `pwsh -Command "Get-Date"`,
    `bash -c "ls"`,
    "node - <<'EOF'\nconsole.log(1)\nEOF",
  ])
    assert.equal(u(c), true, c);
  // M3: code with no write-capable construct only reads.
  for (const c of [
    `node -e "console.log(1)"`,
    `node -p "1+1"`,
    `python -c "print(1)"`,
    `perl -e 'print 1'`,
    `ruby -e 'puts 1'`,
    `bun -e "console.log(1)"`,
  ])
    assert.equal(u(c), false, c);
  assert.equal(u("grep -n x a.json | head -5"), false);
  assert.equal(u("sed -i s/a/b/ f.txt"), false);
});

test("readers with an output operand or flag name it as a target; plain reads name nothing", () => {
  assert.deepEqual(t("base64 -d x -o out.bin"), ["out.bin"]);
  assert.deepEqual(t("base64 -do out.bin x"), ["out.bin", "x"]);
  assert.deepEqual(t("base64 --output=out.bin x"), ["out.bin"]);
  assert.deepEqual(t("base64 -d in out"), ["out"]);
  assert.deepEqual(t("xxd -r dump.hex out.bin"), ["out.bin"]);
  assert.deepEqual(t("xxd -c16 in out"), ["out"]);
  assert.deepEqual(t("less -o log.txt f"), ["log.txt"]);
  assert.deepEqual(t("less -Olog.txt f"), ["log.txt"]);
  assert.deepEqual(t("less --log-file=log.txt f"), ["log.txt"]);
  assert.deepEqual(t("less --log log.txt f"), ["log.txt"]);
  assert.deepEqual(t("more -o log.txt f"), ["log.txt"]);
  for (const c of [
    "base64 f",
    "base64 -w 0 f",
    "xxd f",
    "xxd -l 16 -s -0x10 f",
    "less -N f",
    "more f",
  ]) {
    assert.deepEqual(t(c), [], c);
    assert.equal(shellWriteTargets(c).uncertain, false, c);
  }
});

test("a reader given a scriptblock, an exec flag, or a verb dropped from READERS is uncertain", () => {
  const u = (c) => shellWriteTargets(c).uncertain;
  for (const c of [
    "gc a | Where-Object { $_ }",
    "gc a | where {'a' -eq $_}",
    "gci | Select-Object @{n='a';e={1}}",
    "gci | Select-Object -ExpandProperty { $_.Name }",
    "gc a | Measure-Object -Property { 1 }",
    "gc a | ConvertFrom-Json | Where-Object { $_.x }",
    "rg --pre ./x.sh foo",
    "rg --pre=./x.sh foo",
    "less +!cmd f",
    "file -C -m magic",
    "ag foo",
    "ack foo",
    "most f",
  ])
    assert.equal(u(c), true, c);
  for (const c of [
    "gci | Where-Object Name -eq x",
    "gc a | Select-Object -First 5",
    "gc a | ConvertFrom-Json",
    "gc a | Measure-Object -Line",
    "grep '{' a",
    "cat $" + "{HOME}/a", // a variable, not a scriptblock
    "{ cat a; }",
    "rg --pre-glob '*.gz' foo",
    "file a",
  ])
    assert.equal(u(c), false, c);
});

test("robocopy/xcopy: /options are never paths; dst plus the file list are the landings", () => {
  assert.deepEqual(t("robocopy C:/x D:/y a.json b.json /R:1 /XF skip.json"), [
    "D:/y",
    "D:/y/a.json",
    "D:/y/b.json",
  ]);
  assert.deepEqual(t("robocopy C:/x D:/y /LOG:C:/t/log.txt"), ["C:/t/log.txt", "D:/y"]);
  assert.deepEqual(t("xcopy a.txt D:/y /Y"), ["D:/y", "D:/y/a.txt"]);
  // A recursive file list matches anywhere below dst: dst is a merge landing.
  assert.deepEqual(shellWriteTargets("robocopy snap . x.json /S").trees, [
    { p: ".", kind: "merge" },
  ]);
});

test("tree copies report their landings; treeHits resolves them against the project root", () => {
  const hits = (c) => {
    const r = shellWriteTargets(c);
    return r.trees.some((x) => treeHits(x, "/repo", [".playdreams"], r.dirLost));
  };
  for (const c of [
    "cp -r /tmp/snap/.playdreams .",
    "cp -r snap/.playdreams ./",
    "cp -r snap/. .playdreams/",
    "cp -r snap/. ./",
    'cp -r x "$PWD"',
    "cp -r snap/. /repo",
    "cp -r snap/. /REPO/",
    "cd sub && cp -r snap/. ..",
    "cd $X && cp -r snap/. here",
    "robocopy snap .playdreams",
    "robocopy snap . /E",
    "xcopy snap .playdreams /E /I",
    "rsync -a snap/ .",
    "mv /tmp/snap/.playdreams .",
    "cp -r snap/. /other/wt/.playdreams",
  ])
    assert.equal(hits(c), true, c);
  for (const c of [
    "cp -r src dist",
    "cp -r src .",
    "cp -r .playdreams /tmp/b",
    "cd /tmp && cp -r snap/. .",
    "robocopy build dist /E",
    "mv notes.md .playdreams/",
    "cp a b",
  ])
    assert.equal(hits(c), false, c);
});

test("robocopy /MOV and /MOVE delete the source: its files (or src/*) and, for /MOVE, src", () => {
  assert.ok(t("robocopy src D:/y a.json /MOV").includes("src/a.json"));
  assert.ok(t("robocopy src D:/y /MOV").includes("src/*"));
  assert.ok(t("robocopy src D:/y a.json /S /MOV").includes("src/*"));
  const move = t("robocopy src D:/y /MOVE");
  assert.ok(move.includes("src") && move.includes("src/*"));
  assert.equal(t("robocopy src D:/y a.json").includes("src/a.json"), false, "a copy keeps src");
});

test("hasGlob: wildcard characters and brace lists or ranges, not literal braces", () => {
  for (const g of ["[]x]", "[!]x]", "{.playdreams/x,y}", "{{x},config}", "{1..3}", "a*", "a?", "]"])
    assert.equal(hasGlob(g), true, g);
  for (const literal of ["dist/a.txt", "}", "{}", "{foo}", '{"a":1}'])
    assert.equal(hasGlob(literal), false, literal);
});

test("a globbed tree landing or source is unresolvable: it hits", () => {
  const hits = (c) => {
    const r = shellWriteTargets(c);
    return r.trees.some((x) => treeHits(x, "/repo", [".playdreams"], r.dirLost));
  };
  for (const c of [
    "cp -r /tmp/snap/.playd* .",
    "cp -r /tmp/snap/[!]x]playdreams .",
    "cp -r snap dist/{x,.playdreams}",
    "robocopy snap .play*",
  ])
    assert.equal(hits(c), true, c);
});

test("cp -T / --no-target-directory makes DEST a merge landing; -t is case-sensitive", () => {
  const trees = (c) => shellWriteTargets(c).trees;
  for (const c of [
    "cp -rT snap .",
    "cp -r -T snap .playdreams",
    "cp -a --no-target-directory snap .",
  ])
    assert.ok(
      trees(c).some((x) => x.kind === "merge"),
      c,
    );
  assert.equal(
    trees("cp -r -t dist snap").some((x) => x.kind === "merge"),
    false,
  );
  assert.deepEqual(t("cp -t dist a"), ["dist", "dist/a"]); // -t takes the target directory
  assert.deepEqual(t("cp -T a b"), ["b", "b/a"], "-T is not -t: a is the source, not -t's value");
  assert.deepEqual(t("Copy-Item a -DESTINATION b"), ["b", "b/a"]); // PowerShell: any case
});

test("GNU long-option abbreviations on cp/mv/install are judged by prefix, failing closed", () => {
  const r = (c) => shellWriteTargets(c);
  const merges = (c) => r(c).trees.some((x) => x.kind === "merge");
  for (const c of [
    "cp -r --no-t snap .",
    "cp --no-target snap .",
    "mv --no- snap .",
    "cp --no-tar snap x",
  ])
    assert.equal(merges(c), true, c);
  assert.deepEqual(t("cp --t=dist a"), ["dist", "dist/a"]);
  assert.deepEqual(t("cp --targ dist a"), ["dist", "dist/a"]);
  assert.deepEqual(t("install --target-d=dist a"), ["dist", "dist/a"]);
  assert.ok(r("cp --rec snap .playdreams").trees.length, "--rec is --recursive");
  assert.equal(r("cp --frobnicate a b").uncertain, true, "an unknown long option");
  for (const c of ["cp --force a b", "cp --preserve=mode a b", "mv --verbose a b"])
    assert.equal(r(c).uncertain, false, c);
});

test("cp/mv/install short clusters decode left to right as getopt does", () => {
  assert.deepEqual(t("cp -rt .playdreams x"), [".playdreams", ".playdreams/x"]);
  assert.deepEqual(t("cp -rt.playdreams x"), [".playdreams", ".playdreams/x"]);
  assert.deepEqual(t("cp -at .playdreams x"), [".playdreams", ".playdreams/x"]);
  assert.deepEqual(t("mv -ft dist a b"), ["a", "b", "dist", "dist/a", "dist/b"]);
  assert.ok(
    shellWriteTargets("cp -rTv snap .").trees.some((x) => x.kind === "merge"),
    "T anywhere merges",
  );
  assert.equal(shellWriteTargets("cp -rq a b").uncertain, true, "an unknown letter");
  assert.equal(shellWriteTargets("cp -rfv a b").uncertain, false);
  assert.deepEqual(t("cp -- -t a"), ["a", "a/-t"], "after -- every word is an operand");
});

test("cp / mv as PowerShell aliases: -Path, -LiteralPath, -Destination by prefix, any case", () => {
  assert.ok(t("cp -Path a .playdreams/x").includes(".playdreams/x/a")); // and the GNU reading
  assert.ok(t("mv -LiteralPath a .playdreams/x").includes(".playdreams/x/a"));
  assert.deepEqual(t("cp -Destination .playdreams/x a"), [".playdreams/x", ".playdreams/x/a"]);
  assert.deepEqual(t("cp -dest:.playdreams/x a"), [".playdreams/x", ".playdreams/x/a"]);
  for (const c of ["copy -Frobnicate a b", "cp -pa a b"])
    assert.ok(shellWriteTargets(c).uncertain, c);
  assert.deepEqual(t("cp -fr a .playdreams/x"), [".playdreams/x", ".playdreams/x/a"]);
});
