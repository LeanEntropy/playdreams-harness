import assert from "node:assert/strict";
import { test } from "node:test";
import {
  expandSymbols,
  identifiersIn,
  loadPathsIn,
  resolveLoadPaths,
  stringSymbols,
  symbolInitializer,
} from "./gdscript-symbols.mjs";

// ── The shapes that DIFFERED between the two private hops this module replaces ──────────────
// player-driven's own matcher understood ONE shape: `const SCREAMING: String = "…"` with a
// double-quoted literal. art-scene-binding's understood const AND var, any case, multi-line.
// So the same script resolved in one checker and not the other; these pin the union.

test("const, var, `:=` and `: Type =` all resolve to their string", () => {
  const gd = `extends Node

const DRIVER := "res://pipeline/conformance_driver.gd"
const TYPED: String = "res://a.gd"
var replay_path = "res://replay.gd"
var lower := "res://lower.gd"
static var shared := "res://shared.gd"
`;
  const s = stringSymbols(gd);
  assert.equal(s.get("DRIVER"), "res://pipeline/conformance_driver.gd", "`:=` was a blind spot");
  assert.equal(s.get("TYPED"), "res://a.gd");
  assert.equal(s.get("replay_path"), "res://replay.gd", "a `var` was a blind spot");
  assert.equal(s.get("lower"), "res://lower.gd");
  assert.equal(s.get("shared"), "res://shared.gd");
});

test("only a LONE string literal counts — a computed value is not a known constant", () => {
  const s = stringSymbols(`
const A = "res://a.gd" + suffix
const B = str(x)
const C = "res://c.gd"  # trailing comment is fine
const D = 'res://d.gd'
`);
  assert.equal(s.has("A"), false);
  assert.equal(s.has("B"), false);
  assert.equal(s.get("C"), "res://c.gd");
  assert.equal(s.get("D"), "res://d.gd");
});

test("expandSymbols substitutes known names and leaves unknown ones alone", () => {
  const s = new Map([["DRIVER", "res://d.gd"]]);
  assert.equal(expandSymbols("load(DRIVER)", s), 'load("res://d.gd")');
  assert.equal(expandSymbols("load(OTHER)", s), "load(OTHER)");
  assert.equal(expandSymbols("load(X)", new Map()), "load(X)");
});

test("symbolInitializer spans a multi-line table until its brackets balance", () => {
  const gd = `const ICONS := {
	"a": preload("res://art/a.png"),
	"b": preload("res://art/b.png"),
}

func _ready() -> void:
	pass
`;
  const init = symbolInitializer(gd, "ICONS");
  assert.deepEqual(loadPathsIn(init), ["res://art/a.png", "res://art/b.png"]);
  assert.equal(symbolInitializer(gd, "NOPE"), "");
});

test("resolveLoadPaths prefers literals, then hops ONE symbol, then gives up", () => {
  const gd = `const ICONS := { "a": preload("res://art/a.png") }
var chosen = null
`;
  assert.deepEqual(resolveLoadPaths(gd, 'preload("res://direct.png")'), ["res://direct.png"]);
  assert.deepEqual(resolveLoadPaths(gd, "ICONS.get(key, null)"), ["res://art/a.png"]);
  assert.deepEqual(resolveLoadPaths(gd, "chosen"), [], "an unresolvable name is left unresolved");
});

test("identifiersIn puts SCREAMING_CASE first and drops keywords", () => {
  assert.deepEqual(identifiersIn("ICONS.get(key, null)"), ["ICONS", "key"]);
});
