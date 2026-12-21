// Terminal adapters per OS, all with injected lookups: nothing is spawned.
import assert from "node:assert/strict";
import test from "node:test";
import { terminalPlan } from "./terminal-plan.mjs";
import { CLOSED_EXIT, ps1Script, psQuote, shQuote, shScript } from "./terminal-script.mjs";

const has = (names) => (c) => (names.includes(c) ? `/abs/${c}` : null);

test("windows: wt.exe new window with title and dir, then a detached powershell fallback", () => {
  const p = terminalPlan({
    platform: "win32",
    script: "C:\\h\\tab\\t.ps1",
    cwd: "C:\\h",
    env: { SystemRoot: "C:\\Windows" },
    resolve: has(["wt.exe"]),
  });
  assert.deepEqual(
    p.candidates.map((c) => c.name),
    ["wt", "powershell"],
  );
  const [wt, ps] = p.candidates;
  assert.deepEqual(wt.args.slice(0, 6), [
    "-w",
    "new",
    "--title",
    "Jen - Art Studio",
    "-d",
    "C:\\h",
  ]);
  assert.ok(wt.args.includes("-File") && wt.args.at(-1) === "C:\\h\\tab\\t.ps1");
  assert.match(ps.file, /WindowsPowerShell.v1\.0.powershell\.exe$/);
  assert.deepEqual(ps.options, {});
  assert.ok(!p.candidates.some((c) => /cmd(\.exe)?$/i.test(c.file)), "never cmd /c start");
});

test("windows: a ';' anywhere is refused (wt.exe would split the command)", () => {
  const p = terminalPlan({
    platform: "win32",
    script: "C:\\a;b\\t.ps1",
    cwd: "C:\\h",
    resolve: has([]),
  });
  assert.equal(p.candidates.length, 0);
  assert.match(p.error, /";"/);
});

test("macOS: osascript with the script path as an argv item, quoted in AppleScript", () => {
  const p = terminalPlan({
    platform: "darwin",
    script: "/p/it's here.sh",
    cwd: "/p",
    resolve: has(["osascript"]),
  });
  const [c] = p.candidates;
  assert.equal(c.file, "/abs/osascript");
  assert.equal(c.args.at(-1), "/p/it's here.sh");
  assert.ok(c.args.join(" ").includes("quoted form of (item 1 of argv)"));
  assert.ok(
    !c.args.slice(0, -1).join(" ").includes("it's"),
    "the path is never spliced into source",
  );
});

test("linux: first found graphical terminal; headless falls back to tmux; a named one is used", () => {
  const g = terminalPlan({
    platform: "linux",
    script: "/p/t.sh",
    cwd: "/p",
    env: { DISPLAY: ":0" },
    resolve: has(["kitty", "xterm"]),
  });
  assert.deepEqual(
    g.candidates.map((c) => c.name),
    ["kitty", "xterm"],
  );
  assert.deepEqual(g.candidates[1].args, ["-T", "Jen - Art Studio", "-e", "/bin/sh", "/p/t.sh"]);
  const h = terminalPlan({
    platform: "linux",
    script: "/p/t.sh",
    cwd: "/p",
    env: {},
    resolve: has(["kitty", "tmux"]),
  });
  assert.deepEqual(
    h.candidates.map((c) => c.name),
    ["tmux"],
  );
  assert.deepEqual(h.candidates[0].args.slice(-2), ["/bin/sh", "/p/t.sh"]);
  const none = terminalPlan({
    platform: "linux",
    script: "/p/t.sh",
    cwd: "/p",
    env: {},
    resolve: has([]),
  });
  assert.match(none.error, /no display and no tmux/);
  const named = terminalPlan({
    platform: "linux",
    script: "/p/t.sh",
    cwd: "/p",
    terminal: "konsole",
    env: {},
    resolve: has(["konsole"]),
  });
  assert.deepEqual(named.candidates[0].args, ["-e", "/bin/sh", "/p/t.sh"]);
});

test("tab scripts quote every value and skip the pause on 0 and the closed code", () => {
  const f = {
    title: "Jen",
    cwd: "/p/o'brien",
    node: "/n/node",
    wrapper: "/w/run.mjs",
    ticket: "abcd",
  };
  const sh = shScript(f);
  assert.ok(sh.includes(`cd ${shQuote("/p/o'brien")} || exit 1`));
  assert.equal(shQuote("o'b"), `'o'\\''b'`);
  assert.ok(sh.includes(`-ne ${CLOSED_EXIT}`));
  const ps = ps1Script({ ...f, cwd: "C:\\o'brien" });
  assert.ok(ps.includes(`Set-Location -LiteralPath ${psQuote("C:\\o'brien")}`));
  assert.equal(psQuote("o'b"), "'o''b'");
  assert.ok(ps.includes(`-ne ${CLOSED_EXIT}`));
  assert.ok(!/credential/i.test(sh + ps), "the script never carries the credential");
});
