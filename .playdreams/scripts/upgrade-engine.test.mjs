import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readVerified, VERIFIED_REL } from "./lib/engine-version.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { coerceVersion, parseArgs, planUpgrade, runUpgrade } from "./upgrade-engine.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RULES = join(
  HERE,
  "..",
  "mcp-servers",
  "godot-game-engineering",
  "resources",
  "validation-rules.json",
);
const CFG_REL = join(".playdreams", "config.json");

test("coerceVersion: bare major.minor defaults to .stable", () => {
  assert.deepEqual(coerceVersion("4.7"), {
    majorMinor: "4.7",
    patch: null,
    status: "stable",
    full: "4.7.stable",
  });
});
test("coerceVersion: fully-qualified string still parses", () => {
  assert.equal(coerceVersion("4.6.2.stable.official.abc")?.full, "4.6.2.stable");
});
test("coerceVersion: junk → null", () => assert.equal(coerceVersion("nope"), null));

test("planUpgrade always emits the manual checklist (binary + templates + restart)", () => {
  const msg = planUpgrade({
    majorMinor: "4.7",
    full: "4.7.stable",
    reconciled: ["config.json"],
    verification: [],
    templatesOk: false,
    templatesDir: "/t",
  });
  assert.match(msg, /install the Godot 4\.7 binary/i);
  assert.match(msg, /export templates/i);
  assert.match(msg, /restart Claude Code/i);
  assert.match(msg, /play the game/i);
});
test("planUpgrade reports templates found when ok", () => {
  const msg = planUpgrade({
    majorMinor: "4.7",
    full: "4.7.stable",
    reconciled: [],
    verification: [],
    templatesOk: true,
    templatesDir: "/t",
  });
  assert.match(msg, /FOUND/);
  assert.match(msg, /already aligned/);
});

// A temp project on Godot `declared`, optionally with a GUT suite (tests/ + addons/gut/).
function project({ declared = "4.7", suite = true } = {}) {
  const root = makeTempDir("upgrade-engine-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, CFG_REL),
    `${JSON.stringify({ engine: "godot", engineVersions: { godot: declared } }, null, 2)}\n`,
  );
  writeFileSync(
    join(root, "project.godot"),
    `config_version=5\n\n[application]\nconfig/features=PackedStringArray("${declared}", "GL Compatibility")\n`,
  );
  if (suite) {
    mkdirSync(join(root, "tests"), { recursive: true });
    mkdirSync(join(root, "addons", "gut"), { recursive: true });
  }
  return root;
}
const cfgGodot = (root) =>
  JSON.parse(readFileSync(join(root, CFG_REL), "utf8")).engineVersions.godot;
const activeAt = (majorMinor) => () => ({ majorMinor, full: `${majorMinor}.stable`, bin: "/b" });
// A fake check runner: records each call's args; `fail` names a check id whose run fails.
function checks({ fail } = {}) {
  const calls = [];
  const runCheck = (_root, args) => {
    calls.push(args);
    const id = args.includes("--record-tests")
      ? "gut"
      : /godot-import/.test(args[0])
        ? "import"
        : "smoke";
    return id === fail ? { ok: false, tail: `${id} exploded: line 42` } : { ok: true, tail: "" };
  };
  return { calls, runCheck };
}
const now = () => "2026-12-15T00:00:00.000Z";

test("runUpgrade refuses a below-floor target without running a check", () => {
  const root = project();
  const c = checks();
  const r = runUpgrade({
    root,
    version: "4.5",
    active: activeAt("4.5"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /below the godot minimum 4\.6/);
  assert.equal(c.calls.length, 0);
  assert.equal(cfgGodot(root), "4.7");
});

test("runUpgrade refuses when the active binary is not the target version", () => {
  const root = project();
  const c = checks();
  const r = runUpgrade({
    root,
    version: "4.8",
    active: activeAt("4.7"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /point \.env GODOT_BIN at a 4\.8 build/);
  assert.equal(c.calls.length, 0);
  assert.equal(cfgGodot(root), "4.7");
});

test("runUpgrade: every check passes → verified record + config promoted", () => {
  const root = project();
  const c = checks();
  const r = runUpgrade({
    root,
    version: "4.8",
    active: activeAt("4.8"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /check by hand:\n {2}- Saves[\s\S]+Purchases[\s\S]+A way back/);
  assert.deepEqual(r.verified, ["import", "smoke", "gut"]);
  assert.deepEqual(readVerified(root).godot["4.8"].checks, ["import", "smoke", "gut"]);
  assert.equal(cfgGodot(root), "4.8");
});

test("runUpgrade: a failing check leaves the version untested and names the check + tail", () => {
  const root = project();
  const c = checks({ fail: "smoke" });
  const r = runUpgrade({
    root,
    version: "4.8",
    active: activeAt("4.8"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, false);
  assert.equal(existsSync(join(root, VERIFIED_REL)), false);
  assert.match(r.message, /4\.8 stays untested/);
  assert.match(r.message, /smoke/);
  assert.match(r.message, /smoke exploded: line 42/);
  assert.doesNotMatch(r.message, /check by hand/);
  assert.equal(c.calls.length, 2, "gut is not run after smoke fails");
  // Review M2: verification runs BEFORE any store is written, so a failure leaves them as they were.
  assert.equal(cfgGodot(root), "4.7");
  assert.match(readFileSync(join(root, "project.godot"), "utf8"), /PackedStringArray\("4\.7"/);
  assert.doesNotMatch(r.message, /reconciled:/);
});

test("runUpgrade: no GUT suite → gut skipped, verified holds import + smoke", () => {
  const root = project({ suite: false });
  const c = checks();
  const r = runUpgrade({
    root,
    version: "4.8",
    active: activeAt("4.8"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.verified, ["import", "smoke"]);
  assert.match(r.message, /no GUT suite \(tests\/ \+ addons\/gut\/\)/);
  assert.equal(c.calls.length, 2);
});

test("runUpgrade --downgrade to an older version runs the checks, then lowers the stores", () => {
  const root = project({ declared: "4.8" });
  const c = checks();
  const r = runUpgrade({
    root,
    version: "4.7",
    downgrade: true,
    active: activeAt("4.7"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, true, r.message);
  assert.equal(cfgGodot(root), "4.7");
  assert.match(readFileSync(join(root, "project.godot"), "utf8"), /PackedStringArray\("4\.7"/);
  assert.equal(c.calls.length, 3);
});

test("runUpgrade never writes the validator rule file", () => {
  const before = readFileSync(RULES);
  const root = project();
  const c = checks();
  const r = runUpgrade({
    root,
    version: "4.8",
    active: activeAt("4.8"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(readFileSync(RULES), before);
});

// --- Review M2: a downgrade needs --downgrade, and stores are written only after every check passes ---
test("runUpgrade to an older version WITHOUT --downgrade is refused before any check or write", () => {
  const root = project({ declared: "4.8" });
  const c = checks();
  const r = runUpgrade({
    root,
    version: "4.7",
    active: activeAt("4.7"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /older than the project \(4\.8\)/);
  assert.match(r.message, /\/upgrade-engine 4\.7 --downgrade/);
  assert.equal(c.calls.length, 0);
  assert.equal(cfgGodot(root), "4.8");
});

test("runUpgrade --downgrade whose check fails lowers nothing", () => {
  const root = project({ declared: "4.8" });
  const c = checks({ fail: "import" });
  const r = runUpgrade({
    root,
    version: "4.7",
    downgrade: true,
    active: activeAt("4.7"),
    runCheck: c.runCheck,
    now,
  });
  assert.equal(r.ok, false);
  assert.equal(cfgGodot(root), "4.8");
  assert.match(readFileSync(join(root, "project.godot"), "utf8"), /PackedStringArray\("4\.8"/);
  assert.equal(existsSync(join(root, VERIFIED_REL)), false);
});

test("runUpgrade: the checks see the OLD stores (verify first), the stores move after", () => {
  const root = project();
  const seen = [];
  const r = runUpgrade({
    root,
    version: "4.8",
    active: activeAt("4.8"),
    runCheck: (rt) => {
      seen.push(cfgGodot(rt));
      return { ok: true, tail: "" };
    },
    now,
  });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(seen, ["4.7", "4.7", "4.7"]);
  assert.equal(cfgGodot(root), "4.8");
});

test("parseArgs: a version and the explicit --downgrade flag, in either order", () => {
  assert.deepEqual(parseArgs(["4.7", "--downgrade"]), { version: "4.7", downgrade: true });
  assert.deepEqual(parseArgs(["--downgrade", "4.7"]), { version: "4.7", downgrade: true });
  assert.deepEqual(parseArgs([]), { version: undefined, downgrade: false });
  assert.throws(() => parseArgs(["--down"]), /unknown flag "--down"/);
});
