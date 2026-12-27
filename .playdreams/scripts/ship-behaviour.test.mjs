// @policy-test
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";
import { auditScript, EXCLUDED_ENTRY_FUNCS } from "./player-driven.mjs";

// ship-BEHAVIOUR — the companion to ship-boundary.test.mjs.
//
// ship-boundary checks that the shipped surface is COMPLETE and does not leak dev paths: it
// verifies PRESENCE and hashes. stock-hashes verifies the bytes have not drifted. Neither has any
// opinion about what the shipped code DOES, and that gap shipped a real defect: the canonical
// `godot/device_perf_probe.gd` ran its conformance driver unconditionally from `_ready()`, so
// every project the harness produced received an autoload that played the game by itself. One
// template file was fixed; without this test the CLASS of defect stays shippable and the next
// test-only driver someone adds reintroduces it silently.
//
// So this asserts a BEHAVIOURAL property of the shipped surface: no `.gd` the harness installs may
// drive the game on a bare launch. The file list is DERIVED at test time from the ship manifest
// UNION stock-hashes — never hardcoded, so a newly shipped script is covered the moment it is
// added to either, which is the same moment it starts reaching real projects.

const ROOT = repoRoot(import.meta.url);
const norm = (p) => p.split(path.sep).join("/");

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = path.join(dir, name);
    try {
      if (statSync(full).isDirectory()) walk(full, out);
      else out.push(norm(path.relative(ROOT, full)));
    } catch {
      /* unreadable entry — skip */
    }
  }
  return out;
}

// The shipped `.gd` surface, derived from the two registries that decide what reaches a project.
function shippedGdFiles() {
  const manifest = JSON.parse(
    readFileSync(path.join(ROOT, ".playdreams/template-manifest.json"), "utf8"),
  );
  const stock = JSON.parse(readFileSync(path.join(ROOT, ".playdreams/stock-hashes.json"), "utf8"));
  const set = new Set();
  for (const f of manifest.managed?.files ?? []) if (f.endsWith(".gd")) set.add(norm(f));
  for (const d of manifest.managed?.directories ?? [])
    for (const f of walk(path.join(ROOT, d))) if (f.endsWith(".gd")) set.add(f);
  for (const k of Object.keys(stock.paths ?? stock ?? {}))
    if (typeof k === "string" && k.endsWith(".gd")) set.add(norm(k));
  return [...set].sort();
}

// A test that finds nothing and passes is the failure mode this whole effort exists to stop, so
// the enumeration is asserted before anything is audited.
test("the shipped .gd surface is actually enumerable (guard against a vacuous pass)", () => {
  const files = shippedGdFiles();
  assert.ok(
    files.length >= 10,
    `expected the ship manifest + stock-hashes to name at least 10 .gd files, found ${files.length} — ` +
      "the enumeration broke, so the audit below would pass while checking nothing",
  );
  assert.ok(
    files.some((f) => f.includes("godot/device_perf_probe.gd")),
    "the canonical device perf probe must be in the enumerated surface — it is the file this test exists for",
  );
});

test("SHIP-BEHAVIOUR: no shipped .gd drives the game on a bare launch", () => {
  const offenders = [];
  const skipped = [];
  for (const rel of shippedGdFiles()) {
    let text;
    try {
      text = readFileSync(path.join(ROOT, rel), "utf8");
    } catch {
      skipped.push(rel); // named by a registry but absent from the tree — ship-boundary's problem
      continue;
    }
    // Strictest reading: `autoload: true` also counts self-enabled processing, which is legitimate
    // in a main scene but is the defect shape in a singleton nobody asked for.
    const r = auditScript(text);
    if (r.verdict !== "unguarded") continue;
    for (const u of r.unguarded)
      offenders.push(`${rel}  ${u.entry}() -> ${u.activation}: ${u.line}`);
  }

  assert.deepEqual(
    offenders,
    [],
    offenders.length === 0
      ? ""
      : "A shipped .gd runs a driver on a BARE LAUNCH. Every project the harness produces receives " +
          "this file, so the player presses Play and watches the game play itself:\n  " +
          offenders.join("\n  ") +
          "\n\nA test-only driver is kept out of a player launch by ONE of two mechanisms — there is no " +
          "third, and an export preset CANNOT carry an autoload:\n" +
          "  1. ARMING — read OS.get_cmdline_args()/get_cmdline_user_args() and `return` BEFORE any " +
          "activation, so the node is inert unless a launcher asks for it. Use this when the gate must " +
          "measure the same artifact the store gets (see godot/device_perf_probe.gd).\n" +
          "  2. CUSTOM EXPORT FEATURE — add a feature tag (e.g. `pd_autoplay`) to the test preset only " +
          "and gate on OS.has_feature(...). Baked in at build time, so it also survives Android dropping " +
          "an intent extra. Use this when the driver must not exist in the artifact at all.\n" +
          `(SceneTree scripts are exempt by design: ${EXCLUDED_ENTRY_FUNCS.join(", ")} is excluded because ` +
          "`godot --script <path>` is itself the opt-in — see ENTRY_FUNCS in player-driven.mjs.)",
  );
});
