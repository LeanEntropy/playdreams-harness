// The Keys page editor: untouched bytes stay, EOL/BOM/trailing newline are kept, the first
// active line is the one edited (as the resolver reads it), placeholders and appends, duplicates
// by name, and every single-line value round-trips through parseEnvText.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { test } from "node:test";
import { ADDED_HEADER, applyEdits, disabledVars, quoteValue } from "./env-file-edit.mjs";
import { parseEnvText } from "./env-layers.mjs";

const set = (key, value) => ({ key, op: "set", value });

test("an in-place edit keeps every other byte", () => {
  const src = "# head\n\nA=1\n# B=placeholder\nC = 3 \n# tail";
  const r = applyEdits(src, [set("C", "x")]);
  assert.equal(r.text, "# head\n\nA=1\n# B=placeholder\nC=x\n# tail");
  assert.deepEqual(r.applied, ["C"]);
});

test("CRLF, BOM and a missing trailing newline are kept", () => {
  const r = applyEdits("\uFEFFA=1\r\nB=2", [set("B", "z"), set("NEW_ONE", "n")]);
  assert.equal(r.text, "\uFEFFA=1\r\nB=z\r\nNEW_ONE=n");
  const lf = applyEdits("A=1\n", [set("D", "4")]);
  assert.equal(lf.text, "A=1\nD=4\n");
  assert.equal(applyEdits("", [set("A", "1")]).text, "A=1\n");
});

test("a placeholder is uncommented; a custom key goes under the Studio header", () => {
  const r = applyEdits("# Path to Godot\n# GODOT_BIN=C:/x.exe\n", [set("GODOT_BIN", "C:/g.exe")]);
  assert.equal(r.text, "# Path to Godot\nGODOT_BIN=C:/g.exe\n");
  const c = applyEdits("A=1\n", [set("MINE", "v")], { isCustom: () => true });
  assert.equal(c.text, `A=1\n\n${ADDED_HEADER}\nMINE=v\n`);
  const twice = applyEdits(c.text, [set("MINE_TOO", "w")], { isCustom: () => true });
  assert.equal(twice.text.split(ADDED_HEADER).length, 2, "one header");
});

test("the first active line is edited, later duplicates are reported, clear writes KEY=", () => {
  const r = applyEdits("K=a\n# note\nK=b\n", [set("K", "c")]);
  assert.equal(r.text, "K=c\n# note\nK=b\n");
  assert.deepEqual(r.duplicates, ["K"]);
  assert.equal(parseEnvText(r.text).K, "c", "the resolver reads the edited line");
  const cl = applyEdits("# keep me\nK=a\n", [{ key: "K", op: "clear" }]);
  assert.equal(cl.text, "# keep me\nK=\n");
  const none = applyEdits("# K=x\n", [{ key: "K", op: "clear" }]);
  assert.deepEqual(none.applied, [], "nothing active: nothing to clear");
  assert.equal(none.text, "# K=x\n");
});

test("quoting: plain values stay bare, anything else is wrapped", () => {
  assert.equal(quoteValue("C:/Program_Files/x.exe"), "C:/Program_Files/x.exe");
  assert.equal(quoteValue("a b"), '"a b"');
  assert.equal(quoteValue("#x"), '"#x"');
});

test("property: every single-line value round-trips through parseEnvText", () => {
  const alphabet = `abcXYZ019 _-./:@+=,~"'#$\\\`!%^&*()[]{};<>?|\t`;
  for (let n = 0; n < 2000; n++) {
    let v = "";
    const len = randomInt(0, 24);
    for (let i = 0; i < len; i++) v += alphabet[randomInt(0, alphabet.length)];
    const text = applyEdits("# x\nKEY=old\n", [set("KEY", v)]).text;
    assert.equal(parseEnvText(text).KEY ?? "", v, JSON.stringify(v));
  }
});

test("delete removes every active line; a registered key keeps one # KEY= slot, a custom none", () => {
  const del = (key) => ({ key, op: "delete" });
  const reg = applyEdits("# Path\nK=a\nX=1\nK=b\r\n", [del("K")]);
  assert.equal(reg.text, "# Path\n# K=\nX=1\n", "the comment above stays, the slot is first");
  assert.deepEqual([reg.applied, reg.deleted], [["K"], { K: 2 }]);
  assert.equal(parseEnvText(reg.text).K, undefined, "no duplicate becomes active");
  const custom = applyEdits("A=1\nMINE=v\nMINE=w\n", [del("MINE")], { isCustom: () => true });
  assert.equal(custom.text, "A=1\n");
  const lower = applyEdits("openai_api_key=x\nB=2", [del("openai_api_key")], {
    isCustom: () => true,
  });
  assert.equal(lower.text, "B=2", "a hand-written lowercase line can go; no newline added");
  const none = applyEdits("# K=x\n", [del("K")]);
  assert.deepEqual([none.applied, none.text], [[], "# K=x\n"], "nothing active, nothing deleted");
  const back = applyEdits(reg.text, [set("K", "new")]);
  assert.equal(back.text, "# Path\nK=new\nX=1\n", "a later set uncomments the slot in place");
});

test("disable / enable round-trip byte for byte; the resolver never reads a disabled line", () => {
  const src = '﻿A=1\r\n\tB = "x y" \r\nB=dup\r\n# B=placeholder';
  const off = applyEdits(src, [{ key: "B", op: "disable" }]);
  assert.equal(off.text, '﻿A=1\r\n\t# disabled: B = "x y" \r\n# disabled: B=dup\r\n# B=placeholder');
  assert.equal(parseEnvText(off.text).B, undefined);
  assert.deepEqual(disabledVars(off.text), { B: "x y" }, "the first disabled line counts");
  assert.equal(applyEdits(off.text, [{ key: "B", op: "enable" }]).text, src);
  const clash = applyEdits("# disabled: C=1\nC=2\n", [{ key: "C", op: "enable" }]);
  assert.deepEqual([clash.conflicts, clash.applied], [["C"], []]);
  assert.deepEqual(disabledVars("# C=example\n"), {}, "a placeholder is not disabled");
});
