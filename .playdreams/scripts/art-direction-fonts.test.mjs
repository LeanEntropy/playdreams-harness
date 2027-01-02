import assert from "node:assert/strict";
import { test } from "node:test";
import { badApprovedList, checkThemeFonts, fontKey, themeFonts } from "./art-direction-fonts.mjs";

const ad = () => ({ palette: { p: "#000000" }, typography: { approved: ["Baloo2", "Nunito"] } });
const spec = (fonts) =>
  JSON.stringify({
    typography: Object.fromEntries(
      Object.entries(fonts).map(([r, f]) => [r, { font: f, size: 32 }]),
    ),
  });

test("an unapproved display serif in an emitted ui-spec fails and is named with its role", () => {
  const r = checkThemeFonts(ad(), [
    {
      path: "title.spec.json",
      text: spec({
        title: "res://assets/fonts/PlayfairDisplay-Black.ttf",
        button: "res://assets/fonts/Baloo2-Bold.ttf",
      }),
    },
  ]);
  assert.equal(r.status, "fail");
  assert.deepEqual(
    r.unapproved.map((f) => [f.role, f.font]),
    [["title", "res://assets/fonts/PlayfairDisplay-Black.ttf"]],
  );
});

test("approved families in any weight/format, and the built-in default (null), pass", () => {
  const r = checkThemeFonts(ad(), [
    { path: "a.json", text: spec({ button: "Assets/Fonts/Baloo2 SDF.asset", link: null }) },
    {
      path: "theme.tres",
      text: '[gd_resource type="Theme" format=3]\n[ext_resource type="FontFile" path="res://assets/fonts/Nunito-Regular.ttf" id="1"]\n',
    },
  ]);
  assert.equal(r.status, "pass", JSON.stringify(r));
  assert.equal(r.fonts.length, 2);
});

test("family match is EXACT after style/format suffixes: Roboto Slab is not Roboto", () => {
  const roboto = { typography: { approved: ["Roboto"] } };
  const check = (font) => checkThemeFonts(roboto, [{ path: "a.json", text: spec({ t: font }) }]);
  for (const f of ["res://f/RobotoSlab-Bold.ttf", "Roboto Slab", "Assets/RobotoMono SDF.asset"])
    assert.equal(check(f).status, "fail", f);
  for (const f of [
    "res://f/Roboto-Bold.ttf",
    "Assets/Fonts/Roboto SDF.asset",
    "Roboto-BoldItalic.otf",
    "Roboto_Regular.woff2",
    "RobotoLight.ttf",
  ])
    assert.equal(check(f).status, "pass", f);
});

test("a Godot .tres and a USS sheet are read for their fonts; generic CSS families are ignored", () => {
  assert.deepEqual(
    themeFonts(
      "t.tres",
      '[ext_resource type="FontFile" path="res://f/Lobster.ttf" id="1"]\nfont_names = PackedStringArray("Georgia")\n',
    ).map((f) => f.font),
    ["res://f/Lobster.ttf", "Georgia"],
  );
  const uss =
    'Label { -unity-font-definition: url("project://Fonts/Lobster SDF.asset"); font-family: "Georgia", serif; }';
  assert.deepEqual(
    themeFonts("t.uss", uss).map((f) => fontKey(f.font)),
    ["lobster", "georgia"],
  );
});

test("no approved list is unverifiable, never a pass", () => {
  const r = checkThemeFonts({ palette: {} }, [
    { path: "a.json", text: spec({ t: "res://Any.ttf" }) },
  ]);
  assert.equal(r.status, "unverifiable");
});

test("an unreadable theme makes an otherwise clean check unverifiable", () => {
  const r = checkThemeFonts(ad(), [{ path: "a.png", text: "" }]);
  assert.equal(r.status, "unverifiable");
  assert.match(r.errors[0], /not a theme/);
});

test("badApprovedList: absent is fine, empty or non-string entries are not", () => {
  assert.deepEqual(badApprovedList({ typography: {} }), []);
  assert.equal(badApprovedList({ typography: { approved: [] } }).length, 1);
  assert.equal(badApprovedList({ typography: { approved: ["A", 3] } }).length, 1);
});
