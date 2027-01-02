import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePrefab, unquoteScalar } from "./unity-yaml.mjs";

// ---- unquoteScalar unit ----------------------------------------------------
test("unquoteScalar: strips single quotes, keeping an inner colon", () => {
  assert.equal(unquoteScalar("'Music :'"), "Music :");
});

test("unquoteScalar: strips double quotes", () => {
  assert.equal(unquoteScalar('"Hello : World"'), "Hello : World");
});

test("unquoteScalar: '' inside a single-quoted scalar is a literal '", () => {
  assert.equal(unquoteScalar("'it''s ok'"), "it's ok");
});

test("unquoteScalar: leaves unquoted values untouched", () => {
  assert.equal(unquoteScalar("English"), "English");
  assert.equal(unquoteScalar("123"), "123");
  assert.equal(unquoteScalar("fe87c0e1cc204ed4"), "fe87c0e1cc204ed4");
});

test("unquoteScalar: empty quoted scalar -> empty string; lone quote untouched", () => {
  assert.equal(unquoteScalar("''"), "");
  assert.equal(unquoteScalar('""'), "");
  assert.equal(unquoteScalar("'"), "'"); // unbalanced/too-short -> as-is
});

// ---- integration through the real block-map parser -------------------------
const PREFAB = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!114 &300
MonoBehaviour:
  m_GameObject: {fileID: 100}
  m_text: 'Music :'
  m_label: "Hello : World"
  m_note: 'it''s ok'
  m_plain: English
`;

test("parsePrefab: single-quoted-with-colon scalar comes through unquoted", () => {
  const p = parsePrefab(PREFAB).byId.get("300").props;
  assert.equal(p.m_text, "Music :");
  assert.equal(p.m_label, "Hello : World");
  assert.equal(p.m_note, "it's ok");
  assert.equal(p.m_plain, "English");
});
