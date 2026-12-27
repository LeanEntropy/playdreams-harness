// @policy-test
// In a game project, no copy, move, unpack or download lands on the harness's own scripts and checks
// (owner's decision, 2026-12-25). Commands are judged through the dispatchers, never run.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { markAsPublicClone } from "../scripts/lib/dev-repo.fixtures.test.mjs";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";
import { hashManaged } from "../scripts/lib/managed-hash.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { artDispatch } from "./art-pretool-dispatch.mjs";
import { harnessFilesRefusal, releaseHash } from "./lib/harness-files.mjs";

const cwd = guardProject();
const S = ".playdreams/scripts";
const H = ".playdreams/hooks";
const URL_ = "https://h.example";

const REFUSED = [
  ...[S, H, `${S}/lib`, `${H}/lib`].flatMap((d) => [
    `cp /tmp/a.mjs ${d}/a.mjs`,
    `cp /tmp/a.mjs ${d}/`,
    `cp -r /tmp/x ${d}`,
    `cp -r /tmp/x/. ${d}`,
    `mv /tmp/a.mjs ${d}/a.mjs`,
    `rsync -a /tmp/x/ ${d}/`,
    `unzip x.zip -d ${d}`,
    `unzip -od${d} x.zip`,
    `tar xzf x.tgz -C ${d}`,
    `gh release download v1 -D ${d}`,
    `gh run download 1 -D ${d}`,
    `curl -o ${d}/a.mjs ${URL_}/a`,
    `curl -so${d}/a.mjs ${URL_}/a`,
    `curl -O --output-dir ${d} ${URL_}/a.mjs`,
    `wget -O ${d}/a.mjs ${URL_}/a`,
    `wget -P ${d} ${URL_}/a.mjs`,
    `git clone ${URL_}/r.git ${d}/r`,
  ]),
  `cp -f ${S}/a.mjs ${S}/b.mjs`,
  `cp -t ${H} /tmp/a.mjs`,
  `install -m 755 /tmp/a.mjs ${H}/a.mjs`,
  `scp host:/x/a.mjs ${H}/a.mjs`,
  `cd ${H} && cp /tmp/a.mjs .`,
  `cd ${H} && cp /tmp/a.mjs a.mjs`,
  `cd ${H} && curl -sSLO ${URL_}/a.mjs`,
  `cd .playdreams && unzip /tmp/x.zip -d hooks`,
  `D=${H}; cp /tmp/a.mjs $D/a.mjs`,
  `cp /tmp/a.mjs "$PWD/${H}/a.mjs"`,
  `cp /tmp/a.mjs ${join(cwd, H).replaceAll("\\", "/")}/a.mjs`,
  `bash -c 'cp /tmp/a.mjs ${H}/a.mjs'`,
  `eval 'cp /tmp/a.mjs ${H}/a.mjs'`,
  `timeout 5 cp /tmp/a.mjs ${H}/a.mjs`,
  `cat README.md; cp /tmp/a.mjs ${H}/a.mjs`,
  `find /tmp/x -name a.mjs -exec cp {} ${H} \\;`,
  `ls /tmp/x | xargs cp -t ${H}`,
  `gh release download v1 -p a.mjs -O ${H}/a.mjs`,
  `aws s3 cp s3://b/a.mjs ${H}/a.mjs`,
  `cp /tmp/a.mjs .worktrees/x/${H}/a.mjs`,
  // a `cd` in brackets ends with them, and counts inside them
  `(cd /tmp/x && ls); cp a.mjs ${H}/a.mjs`,
  `(cd /tmp/x && npm ci) && cp /tmp/a.mjs ${H}/a.mjs`,
  `(cd ${H} && cp /tmp/a.mjs a.mjs)`,
  `(cd ${H}; (cd /tmp; ls); cp /tmp/a.mjs a.mjs)`,
  `cd ${H}; (cd /tmp; ls); cp /tmp/a.mjs a.mjs`,
  `cat <(cd ${H}; cp /tmp/a.mjs a.mjs)`,
  `f() { cd ${H}; }; f; cp /tmp/a.mjs a.mjs`,
  `case x in x) cd ${H};; esac; cp /tmp/a.mjs a.mjs`,
  `(cd ${H}; case x in x) cp /tmp/a.mjs a.mjs;; esac)`,
  `a=(cd ${H}); "\${a[@]}"; cp /tmp/a.mjs a.mjs`,
  `(cd ${H} # )\ncp /tmp/a.mjs a.mjs\n) # (`,
  `pwsh -c "(cd ${H}); cp C:/tmp/a.mjs a.mjs"`,
];
const PS_REFUSED = [
  `Copy-Item C:/tmp/a.mjs ${H}/a.mjs`,
  `Copy-Item -Recurse -Path C:/tmp/x -Destination ${S}`,
  `Move-Item C:/tmp/a.mjs ${S}/lib/a.mjs -Force`,
  "Copy-Item C:/tmp/a.mjs .playdreams\\hooks\\a.mjs",
  `robocopy C:/tmp/x ${H} /E`,
  `robocopy C:/tmp/x ${H} a.mjs`,
  `xcopy /Y C:/tmp/a.mjs ${H}`,
  `Expand-Archive x.zip -DestinationPath ${H} -Force`,
  `Invoke-WebRequest ${URL_}/a -OutFile ${H}/a.mjs`,
  `iwr ${URL_}/a -OutFile ${H}/a.mjs`,
  `Start-BitsTransfer ${URL_}/a.mjs ${H}/a.mjs`,
  `(Set-Location ${H}); Copy-Item C:/tmp/a.mjs a.mjs`, // here the folder change lasts
];
const ALLOWED = [
  // out of these folders
  "cp .playdreams/scripts/update-harness.mjs /tmp/u.mjs",
  `cp -r ${S} /tmp/scripts-backup`,
  `cp ${H}/a.mjs "$TMP/.playdreams/hooks/a.mjs"`,
  `cp -r ${H} backup/.playdreams/hooks`,
  `rsync -a ${S}/ /tmp/s/`,
  `tar czf /tmp/s.tgz ${S}`,
  `cp ${S}/a.mjs tools/a.mjs`,
  // reading, running, testing
  `cat ${H}/a.mjs`,
  `node ${S}/a.mjs`,
  `node --test ${S}/a.test.mjs`,
  `node ${S}/run-smoke.mjs && cp /tmp/a.png docs/a.png`,
  `grep -rn "cp /tmp/a ${H}/a.mjs" docs`,
  `git commit -m "docs: cp /tmp/a ${H}/a.mjs is refused"`,
  // a `cd` in brackets is over after them
  `(cd ${S} && npm ci) && cp /tmp/a.png assets/a.png`,
  `(cd ${S}; ls); curl -o assets/a.png ${URL_}/a`,
  `(cd ${H} && ls) | head; cp a.png b.png`,
  `(cd ${S} && (cd lib; ls)); cp a.png b.png`,
  // git
  `git restore ${H}/a.mjs`,
  `git checkout HEAD~1 -- ${H}/a.mjs`,
  `git mv ${S}/a.mjs ${S}/b.mjs`,
  `git add ${S} ${H}`,
  // the harness's own commands
  "node .playdreams/scripts/update-harness.mjs --apply",
  "node .playdreams/scripts/install-into.mjs ../game",
  "node .playdreams/scripts/resolve-sidecars.mjs --apply-safe",
  "node .playdreams/scripts/engine-switch.mjs --to web",
  "node .playdreams/scripts/eject.mjs",
  "node .playdreams/scripts/projection-build.mjs",
  // folders with the same names elsewhere
  "cp /tmp/a.mjs scripts/a.mjs",
  "cp -r /tmp/x hooks",
  "cp /tmp/a.mjs /tmp/x/.playdreams/hooks/a.mjs",
  "unzip x.zip -d Game/scripts",
  `curl -o Game/scripts/a.gd ${URL_}/a`,
];
const PS_ALLOWED = [
  `Copy-Item ${H}/a.mjs C:/tmp/a.mjs`,
  `Copy-Item -Recurse ${S} C:/tmp/s`,
  `Get-Content ${H}/a.mjs`,
];

const art = (command, tool = "Bash") =>
  artDispatch({ tool_name: tool, tool_input: { command }, cwd });

test("a copy, a move, an unpack or a download onto the harness's scripts is refused", () => {
  for (const [list, tool] of [
    [REFUSED, "Bash"],
    [PS_REFUSED, "PowerShell"],
  ])
    for (const c of list) {
      const r = judge(cwd, c, tool);
      assert.equal(r.gate, "self-unlock-guard", c);
      assert.match(r.message.split("\n")[0], /the user runs the command with the `!` prefix/, c);
      assert.equal(art(c, tool).gate, "art-record-guard", c);
    }
  assert.equal(judge(cwd, "cp /tmp/a.mjs .playdreams/{hooks,x}/").block, true);
});

test("copying out, reading, running, git and the harness's own commands are not", () => {
  for (const [list, tool] of [
    [ALLOWED, "Bash"],
    [PS_ALLOWED, "PowerShell"],
  ])
    for (const c of list) {
      const r = judge(cwd, c, tool);
      assert.equal(r.block, false, `${c}: ${r.gate} ${r.message}`);
      assert.equal(art(c, tool).block, false, c);
    }
});

test("the harness's own development repository is left alone, a worktree of it too", () => {
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const dev = guardProject();
  const name = ["playdreams-harness", "dev"].join("-"); // the public export refuses the whole name
  for (const [f, text] of [
    ["package.json", '{"name":"playdreams-harness"}'],
    [".playdreams/personas/a.md", ""],
    [["harness-dev", "_harness-dev.md"].join("/"), ""],
    [".git/config", `[remote "origin"]\n\turl = https://h.example/o/${name}.git\n`],
  ]) {
    mkdirSync(join(dev, f, ".."), { recursive: true });
    writeFileSync(join(dev, f), text);
  }
  const c = `cp /tmp/a.mjs ${H}/a.mjs`;
  assert.equal(judge(dev, c).block, false, repo);
  writeFileSync(join(dev, ".git/config"), "");
  assert.equal(judge(dev, c).block, true, "one marker alone does not switch it off");
});

test("in a clone of the public repo agents may change them, until a game is set up in it", () => {
  const clone = makeTempDir("harness-clone-");
  markAsPublicClone(clone);
  const edit = { file_path: join(clone, S, "a.mjs"), old_string: "a", new_string: "b" };
  const calls = [[`sed -i s/a/b/ ${H}/a.mjs`], [edit, "Edit"]];
  for (const c of calls) assert.equal(judge(clone, ...c).block, false);
  mkdirSync(join(clone, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(clone, ".playdreams/var/state/scope-state.json"), "{}"); // what /new-game writes
  for (const c of calls) {
    const verdict = judge(clone, ...c);
    assert.equal(verdict.block, true);
    assert.match(verdict.message, /BLOCKED \(harness files\)/);
  }
});

test("a .harness-new file is adopted only when it is a released version", () => {
  const game = guardProject();
  const put = (f, text) => writeFileSync(join(game, f), text);
  const released = "export const a = 2;\n";
  const rel = `${H}/a.mjs`;
  const full = join(game, rel).replaceAll("\\", "/");
  put(`${rel}.harness-new`, released.replaceAll("\n", "\r\n"));
  put(`${S}/a.mjs.harness-new`, "export const mine = 1;\n");
  put(
    ".playdreams/stock-hashes.json",
    JSON.stringify({ [rel]: [hashManaged(rel, released)], [`${S}/a.mjs`]: ["0"] }),
  );
  for (const c of [
    `mv ${rel}.harness-new ${rel}`,
    `mv -f ${rel}.harness-new ${rel}`,
    `cp ./${rel}.harness-new ${rel} && rm ${rel}.harness-new`,
    `diff ${rel} ${rel}.harness-new; mv ${rel}.harness-new ${rel}`,
    `cd ${H} && mv a.mjs.harness-new a.mjs`,
    `mv -- ${rel}.harness-new ${rel}`,
    `cp --force ${rel}.harness-new ${rel}`,
    `mv ${full}.harness-new ${rel}`,
    `mv ${rel}.harness-new ${full}`,
  ])
    assert.equal(judge(game, c).block, false, `${c}: ${judge(game, c).message}`);
  for (const c of [
    `Move-Item ${rel}.harness-new ${rel} -Force`,
    `Copy-Item -Path ${rel}.harness-new -Destination ${rel} -Force`,
  ])
    assert.equal(judge(game, c, "PowerShell").block, false, c);
  for (const c of [
    `mv ${S}/a.mjs.harness-new ${S}/a.mjs`, // written by hand
    `mv ${H}/b.mjs.harness-new ${H}/b.mjs`, // not there
    `mv ${rel}.harness-new ${H}/b.mjs`, // another file
    `cp /tmp/${rel}.harness-new ${rel}`, // another folder
    `echo x > ${rel}.harness-new; mv ${rel}.harness-new ${rel}`, // replaced on the way
    `node t.mjs; mv ${rel}.harness-new ${rel}`,
    `mv ${rel}.harness-new ${rel}; cp /tmp/x ${rel}`,
    `mv -- ${S}/a.mjs.harness-new ${S}/a.mjs`,
    `cd /tmp && mv ${rel}.harness-new ${full}`, // another folder
  ]) {
    const r = judge(game, c);
    assert.equal(r.gate, "self-unlock-guard", c);
    assert.match(r.message.split("\n")[0], /the user runs the command with the `!` prefix/, c);
  }
});

test("a refused adoption says to adopt the file in a command of its own", () => {
  const rel = `${H}/a.mjs`;
  for (const c of [
    `node t.mjs; mv ${rel}.harness-new ${rel}`,
    `(mv ${rel}.harness-new ${rel})`,
    `mv ${rel}.harness-new ${H}/`,
    `bash -c 'node t.mjs; mv ${rel}.harness-new ${rel}'`,
  ])
    assert.match(judge(cwd, c).message, /adopt it in a command of its own/, c);
  assert.doesNotMatch(judge(cwd, `cp /tmp/a.mjs ${rel}`).message, /command of its own/);
});

test("the hash is the one the release list holds", () => {
  for (const [rel, data] of [
    ["a.mjs", Buffer.from("\uFEFFx\r\ny\r\n\r\n")],
    ["a.png", Buffer.from([0xff, 0xfe, 13, 10])],
    [`${H}/hook-io.mjs`, readFileSync(new URL("./hook-io.mjs", import.meta.url))],
  ])
    assert.equal(releaseHash(rel, data), hashManaged(rel, data), rel);
});

test("a scratch copy outside the project is free; the project, a clone and a worktree are not", () => {
  const home = guardProject();
  const copy = makeTempDir("scratch-copy-");
  mkdirSync(join(copy, S), { recursive: true });
  const was = process.env.CLAUDE_PROJECT_DIR;
  process.env.CLAUDE_PROJECT_DIR = home;
  try {
    const judged = (dir, command) =>
      harnessFilesRefusal({ tool_name: "Bash", cwd: dir, tool_input: { command } });
    const inside = `cp /tmp/a.mjs ${S}/a.mjs`;
    assert.equal(judged(copy, inside), null, "a command that runs in the copy");
    assert.ok(judged(home, inside), "the project itself");
    const target = join(home, S).replaceAll("\\", "/");
    assert.ok(judged(copy, `cp a.mjs ${target}/a.mjs`), "from the copy onto the project");
    mkdirSync(join(copy, ".git"));
    assert.ok(judged(copy, inside), "a repository may be a real project");
  } finally {
    if (was === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = was;
  }
});
