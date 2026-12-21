import assert from "node:assert/strict";
import { test } from "node:test";
import { familyOf, layoutSections } from "./section-layout.mjs";

test("familyOf strips trailing colour/size/role/state tokens (catalog families)", () => {
  assert.equal(familyOf("Button01_l_BtnText_Blue"), "Button01");
  assert.equal(familyOf("Button01_s_BtnIconText"), "Button01"); // groups with the line above
  assert.equal(familyOf("Button_Round09_BtnIconText_Dark"), "Button_Round09");
  assert.equal(familyOf("Button_Circle74_BtnIcon_White"), "Button_Circle74");
  assert.equal(familyOf("Button_SkillBtn_Dark_Lock"), "Button_SkillBtn");
  assert.equal(familyOf("Popup01_Basic_White"), "Popup01_Basic");
  assert.equal(familyOf("Popup_Chat_Scroll_Dark"), "Popup_Chat_Scroll");
  assert.equal(familyOf("Popup_OutTitle"), "Popup_OutTitle");
});

const COMPS = [
  { name: "Button01_l_BtnText_Blue", category: "button", w: 370, h: 160 },
  { name: "Button01_l_BtnText_Red", category: "button", w: 370, h: 160 },
  { name: "Button_Round05_BtnIcon_White", category: "button", w: 130, h: 130 },
  { name: "Popup01_Basic_White", category: "popup", w: 700, h: 900 },
  { name: "Popup01_Basic_Sky", category: "popup", w: 700, h: 900 },
];

test("layoutSections: sections by category, groups by family, all frames placed", () => {
  const L = layoutSections(COMPS);
  assert.deepEqual(
    L.sections.map((s) => s.category),
    ["button", "popup"],
  ); // sorted
  assert.deepEqual(
    L.sections.map((s) => s.title),
    ["Buttons", "Popups"],
  );

  assert.equal(L.placements.length, COMPS.length);
  assert.deepEqual(L.placements.map((p) => p.name).sort(), COMPS.map((c) => c.name).sort());

  // section carries its member names (for the reorg emitter to adopt into a SECTION)
  const btn = L.sections.find((s) => s.category === "button");
  const pop = L.sections.find((s) => s.category === "popup");
  assert.deepEqual(btn.memberNames.slice().sort(), [
    "Button01_l_BtnText_Blue",
    "Button01_l_BtnText_Red",
    "Button_Round05_BtnIcon_White",
  ]);
  assert.deepEqual(pop.memberNames.slice().sort(), ["Popup01_Basic_Sky", "Popup01_Basic_White"]);

  // Popups section sits strictly below the Buttons section
  assert.ok(
    pop.y > btn.y + btn.h - 1,
    `popup.y ${pop.y} should be below button section end ${btn.y + btn.h}`,
  );

  // two families in Buttons: Button01 (2 colours) + Button_Round05
  assert.deepEqual(btn.groups.map((g) => g.family).sort(), ["Button01", "Button_Round05"]);

  assert.ok(L.titles.some((t) => t.kind === "section" && t.text === "Buttons"));
  assert.ok(L.titles.some((t) => t.kind === "group" && t.text === "Button01"));
});

test("layoutSections: frames within a section do not overlap", () => {
  const many = [];
  for (let i = 0; i < 30; i++)
    many.push({ name: `Button01_l_BtnText_C${i}`, category: "button", w: 370, h: 160 });
  for (let i = 0; i < 12; i++)
    many.push({ name: `Popup0${i % 9}_Basic_C${i}`, category: "popup", w: 700, h: 900 });
  const L = layoutSections(many);
  const boxes = L.placements.map((p) => {
    const c = many.find((m) => m.name === p.name);
    return { x: p.x, y: p.y, w: c.w, h: c.h };
  });
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i],
        b = boxes[j];
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.ok(!overlap, `frames ${i} and ${j} overlap`);
    }
  }
});

test("layoutSections is deterministic", () => {
  assert.equal(JSON.stringify(layoutSections(COMPS)), JSON.stringify(layoutSections(COMPS)));
});
