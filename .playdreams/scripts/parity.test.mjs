// @policy-test
// Rot guard for engines/PARITY.md (B6): every file path and skill the matrix
// references must exist, so the parity map can never silently drift from the
// tree. Gap cells are explicit ("— gap") and allowed; a filled cell pointing
// at a deleted/moved file fails here.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PARITY = path.join(REPO_ROOT, ".playdreams", "engines", "PARITY.md");

const text = readFileSync(PARITY, "utf8");

// Backticked repo paths (files under .playdreams/) referenced by the matrix.
const refs = [...text.matchAll(/`(\.playdreams\/[^`]+)`/g)].map((m) => m[1]);

// Backticked skill names ("`<name>` skill") — must exist as canonical skills
// (cross-engine .playdreams/skills/ or any engine overlay).
const skills = [...text.matchAll(/`([\w-]+)` skill/g)].map((m) => m[1]);

test("PARITY.md references at least a handful of paths and skills (parse sanity)", () => {
  assert.ok(refs.length >= 10, `expected >=10 path refs, found ${refs.length}`);
  assert.ok(skills.length >= 8, `expected >=8 skill refs, found ${skills.length}`);
});

test("every file path PARITY.md references exists", () => {
  const missing = refs.filter((r) => !existsSync(path.join(REPO_ROOT, r)));
  assert.deepEqual(missing, [], `PARITY.md points at missing files: ${missing.join(", ")}`);
});

test("every skill PARITY.md references exists canonically", () => {
  const candidates = (name) => [
    path.join(REPO_ROOT, ".playdreams", "skills", name, "SKILL.md"),
    ...["godot", "unity", "web"].map((e) =>
      path.join(REPO_ROOT, ".playdreams", "engines", e, "skills", name, "SKILL.md"),
    ),
  ];
  const missing = [...new Set(skills)].filter((s) => !candidates(s).some((p) => existsSync(p)));
  assert.deepEqual(missing, [], `PARITY.md references missing skills: ${missing.join(", ")}`);
});

test("gap cells are explicit (the matrix uses the '— gap' marker, not blanks)", () => {
  assert.match(text, /— gap/, "at least one explicit gap marker expected while gaps remain");
  // A table row with an empty cell would hide a gap: || or | | inside the table.
  const tableLines = text.split("\n").filter((l) => l.startsWith("|") && !/^\|[-\s|]+\|$/.test(l));
  const empties = tableLines.filter((l) => /\|\s*\|/.test(l));
  assert.deepEqual(empties, [], "no blank matrix cells — mark gaps explicitly");
});
