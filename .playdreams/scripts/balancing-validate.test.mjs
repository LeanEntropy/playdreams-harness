import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE_HEADER, validateBalancing } from "./balancing-validate.mjs";

const header = BASE_HEADER.join(",");

test("a well-formed base sheet passes", () => {
  const csv = `${header}\nmovement,player_jump_height,3.5,tiles,float,must exceed dash\ncombat,enemy_grunt_hp,12,hp,int,\nui,show_fps,y,,bool,debug only\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.rows.length, 3);
});

test("a missing required header column is an error", () => {
  const csv = `system,parameter,value,unit,notes\nmovement,speed,5,tiles,\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /missing required header column/.test(e) && /type/.test(e)));
});

test("duplicate system+parameter keys are rejected", () => {
  const csv = `${header}\nmovement,speed,5,tiles,int,\nmovement,speed,6,tiles,int,\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /duplicate key/.test(e)));
});

test("same parameter under different systems is fine", () => {
  const csv = `${header}\nmovement,speed,5,tiles,int,\ncombat,speed,6,tiles,int,\n`;
  assert.equal(validateBalancing(csv).ok, true);
});

test("comma-decimal numbers are rejected (dot-decimal discipline, reused from the economy codec)", () => {
  const csv = `${header}\nmovement,speed,"0,35",tiles,float,\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /comma-decimal/.test(e)));
});

test("a date-like numeric cell is rejected (spreadsheet autoformat)", () => {
  const csv = `${header}\nprogression,unlock_day,2026-01-02,count,int,\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /date/.test(e)));
});

test("an int cell that is not whole is rejected", () => {
  const csv = `${header}\ncombat,enemy_hp,12.5,hp,int,\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /not a whole number/.test(e)));
});

test("a bad bool value is rejected", () => {
  const csv = `${header}\nui,show_fps,maybe,,bool,\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, false);
});

test("an unknown type is rejected; an unknown column warns", () => {
  const csv = `${header},color\nmovement,speed,5,tiles,vector,,red\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /unknown type/.test(e)));
  assert.ok(r.warnings.some((w) => /unknown column "color"/.test(w)));
});

test("empty value or parameter is an error", () => {
  const csv = `${header}\nmovement,,5,tiles,int,\ncombat,enemy_hp,,hp,int,\n`;
  const r = validateBalancing(csv);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /empty "parameter"/.test(e)));
  assert.ok(r.errors.some((e) => /empty "value"/.test(e)));
});

test("an empty sheet fails rather than passing vacuously", () => {
  assert.equal(validateBalancing("").ok, false);
});

test("optional source column: a bad source warns, a good one is silent", () => {
  const ok = validateBalancing(`${header},source\nmovement,speed,5,tiles,int,,genre-guide\n`);
  assert.equal(ok.ok, true);
  assert.equal(ok.warnings.length, 0);
  const bad = validateBalancing(`${header},source\nmovement,speed,5,tiles,int,,rumour\n`);
  assert.ok(bad.warnings.some((w) => /unknown source/.test(w)));
});
