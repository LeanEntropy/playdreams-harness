// The game's research `refs/` folder (third-party screenshots, `_art-direction.md` § Visual
// references) is ignored by default, merged into existing projects without clobbering their own
// rules, and a project opts out with `!/refs/` + `!/*/refs/` that later updates respect.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  gitignoreWithHarnessSection,
  HARNESS_GITIGNORE_LINES,
  HARNESS_GITIGNORE_MARKER,
  replaceHarnessGitignoreSection,
  stripHarnessGitignoreSection,
  topUpHarnessGitignore,
} from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const REFS_RULES = ["/refs/", "/*/refs/"];
const OPT_OUT = "!/refs/\n!/*/refs/\n";

// Real git answers which paths a .gitignore ignores; a regex over the rules cannot.
function ignored(gitignoreText, paths) {
  const dir = makeTempDir("gitignore-refs-");
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir, windowsHide: true });
    writeFileSync(join(dir, ".gitignore"), gitignoreText);
    for (const p of paths) {
      mkdirSync(join(dir, p, ".."), { recursive: true });
      writeFileSync(join(dir, p), "x");
    }
    let out = "";
    try {
      out = execFileSync("git", ["check-ignore", "--no-index", ...paths], {
        cwd: dir,
        windowsHide: true,
        encoding: "utf8",
      });
    } catch (e) {
      out = e.stdout || ""; // exit 1 = none ignored
    }
    return new Set(out.split(/\r?\n/).filter(Boolean));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the harness block ignores the game's refs/ by default, with a comment saying why", () => {
  for (const r of REFS_RULES) assert.ok(HARNESS_GITIGNORE_LINES.includes(r), `${r} missing`);
  const comment = HARNESS_GITIGNORE_LINES.find((l) => l.startsWith("#") && /refs\//.test(l));
  assert.ok(comment, "a comment line explains the refs/ rule");
  assert.match(comment, /third-party|copyright/i);
  assert.match(comment, /!\/refs\//, "the comment names the opt-out");
});

test("refs/ at the root and in a one-level game dir is ignored; harness refs/ dirs are not", () => {
  const text = gitignoreWithHarnessSection("");
  const hit = ignored(text, [
    "refs/shot.png",
    "game/refs/shot.png",
    ".playdreams/var/art/refs/abc.png", // committed, content-addressed (art-refs.mjs)
    ".claude/skills/x/refs/a.md",
    "game/scenes/refs/keep.tscn", // a refs/ the game itself owns, deeper down
  ]);
  assert.ok(hit.has("refs/shot.png"));
  assert.ok(hit.has("game/refs/shot.png"));
  assert.ok(!hit.has(".playdreams/var/art/refs/abc.png"), "committed art refs stay tracked");
  assert.ok(!hit.has(".claude/skills/x/refs/a.md"));
  assert.ok(!hit.has("game/scenes/refs/keep.tscn"));
});

test("an existing project gets refs/ topped up without losing its own rules", () => {
  const stale = `Library/\n\n${HARNESS_GITIGNORE_MARKER}\nnode_modules/\n# mine\nbuild/\n`;
  const out = topUpHarnessGitignore(stale);
  for (const r of REFS_RULES) assert.equal(out.split("\n").filter((l) => l === r).length, 1);
  for (const own of ["Library/", "# mine", "build/"]) assert.ok(out.includes(own), own);
  assert.equal(topUpHarnessGitignore(out), out, "idempotent");
  assert.ok(!stripHarnessGitignoreSection(out).includes("/refs/"), "eject removes it");
});

test("opting out with !/refs/ is respected by top-up, first install and replace", () => {
  // Installed before the rule, then opted out: the top-up must not add it back.
  const stale = `${HARNESS_GITIGNORE_MARKER}\nnode_modules/\n\n${OPT_OUT}`;
  const topped = topUpHarnessGitignore(stale);
  for (const r of REFS_RULES) assert.ok(!topped.split("\n").includes(r), `top-up re-added ${r}`);
  // No block yet, opt-out already written: the first install leaves refs/ tracked.
  const first = gitignoreWithHarnessSection(OPT_OUT);
  for (const r of REFS_RULES) assert.ok(!first.split("\n").includes(r), `install added ${r}`);
  // engine-switch strips and re-appends the block AFTER the user's lines.
  const replaced = replaceHarnessGitignoreSection(`${OPT_OUT}\n${gitignoreWithHarnessSection("")}`);
  for (const r of REFS_RULES) assert.ok(!replaced.split("\n").includes(r), `replace added ${r}`);
  const hit = ignored(replaced, ["refs/shot.png", "game/refs/shot.png"]);
  assert.equal(hit.size, 0, "opted-out refs/ is committable");
});

test("opting out at the end of a file that already carries the rule un-ignores refs/", () => {
  const text = `${gitignoreWithHarnessSection("")}\n${OPT_OUT}`;
  assert.equal(topUpHarnessGitignore(text), text, "the update changes nothing");
  assert.equal(ignored(text, ["refs/shot.png", "game/refs/shot.png"]).size, 0);
});

test("the web new-game templates ignore their own refs/ too (a prototype repo of its own)", () => {
  for (const t of ["phaser-vite", "threejs-vite"]) {
    const url = new URL(`../engines/web/templates/${t}/.gitignore`, import.meta.url);
    const lines = readFileSync(url, "utf8").split(/\r?\n/);
    assert.ok(lines.includes("/refs/"), `${t}: /refs/ missing`);
    assert.ok(
      lines.some((l) => l.startsWith("#") && /third-party/i.test(l)),
      `${t}: no comment`,
    );
  }
});
