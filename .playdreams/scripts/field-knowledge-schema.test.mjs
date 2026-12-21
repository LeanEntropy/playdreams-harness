// @policy-test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkStore,
  fingerprintOf,
  STAGES,
  storeFiles,
  storeRel,
  validateRecord,
} from "./field-knowledge-schema.mjs";
import { leakInventory } from "./lesson-leak.mjs";
import { indexText, STORE_INDEX } from "./lib/field-knowledge-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { STAGES as LEDGER_STAGES } from "./scope-state.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHEMA_CLI = join(dirname(fileURLToPath(import.meta.url)), "field-knowledge-schema.mjs");

function good(over = {}) {
  const r = {
    id: "fk-civi-mahjong-test-record",
    agent: "civi",
    scope: "genre",
    genre: "casual/puzzle/solitaire-mahjong",
    engine: "any",
    kind: "method",
    claim: "Build the pairing by reverse removal so every level is solvable by construction.",
    applyWhen: { stages: ["gdd"], tags: ["level-generation"] },
    evidence: [
      {
        type: "harness-commit",
        ref: ".playdreams/agent-extensions/_economy-design.md",
        hash: "09ebb2544dd70da133e92e02b314391400af96e4",
        outcome: "accepted",
      },
    ],
    status: "approved",
    approvedBy: "owner",
    approvedVia: "kb-review:harness-dev/knowledge/reviews/2026-10-23-seed.kbids#L4",
    rev: 1,
    history: [],
    fingerprint: "",
    supersedes: null,
    ...over,
  };
  r.fingerprint = over.fingerprint ?? fingerprintOf(r);
  return r;
}
const MAHJONG_LEAF = "casual/puzzle/solitaire-mahjong";
const errs = (r, deps) => validateRecord(r, deps).errors.join(" | ");

test("the stage list mirrors the gate ledger's", () => {
  assert.deepEqual(STAGES, LEDGER_STAGES);
});

test("a well-formed record validates; its store file follows agent/scope/genre", () => {
  assert.deepEqual(validateRecord(good()), { ok: true, errors: [] });
  assert.equal(
    storeRel(good()),
    ".playdreams/knowledge/civi/genre/casual/puzzle/solitaire-mahjong.jsonl",
  );
  const u = good({ scope: "universal", genre: null });
  assert.equal(validateRecord(u).ok, true);
  assert.equal(storeRel(u), ".playdreams/knowledge/civi/universal/all.jsonl");
  assert.equal(validateRecord(good({ scope: "family", genre: "casual/puzzle" })).ok, true);
});

test("missing agent / scope, bad taxonomy id, leaf family and stale fingerprint are rejected", () => {
  assert.match(errs(good({ agent: undefined })), /agent must be one of/);
  assert.match(errs(good({ scope: undefined })), /scope must be one of/);
  assert.match(errs(good({ genre: "casual/puzzle/mahjong" })), /not a taxonomy id/);
  assert.match(
    errs(good({ scope: "family", genre: MAHJONG_LEAF })),
    /category or category\/subcategory/,
  );
  assert.match(errs(good({ scope: "universal", genre: "casual" })), /carries no genre/);
  assert.match(errs(good({ fingerprint: "0000000000000000" })), /fingerprint mismatch/);
  assert.match(errs(good({ applyWhen: { stages: ["shipping"], tags: [] } })), /applyWhen\.stages/);
  assert.match(errs(good({ status: "nominated" })), /nominated record is not approved yet/);
  assert.match(errs(good({ extra: 1 })), /unknown field "extra"/);
  assert.match(errs(good({ claim: "too short" })), /40\.\.1200/);
});

test("ADVERSARIAL: an absolute path anywhere in the record is rejected", () => {
  const ev = (ref) => [{ ...good().evidence[0], ref }];
  for (const ref of [
    "C:\\Users\\someone\\game\\notes.md",
    "/home/someone/game/notes.md",
    "~/notes.md",
  ])
    assert.match(errs(good({ evidence: ev(ref) })), /ref must be a local relative reference/, ref);
  assert.match(errs(good({ evidence: ev("../outside/notes.md") })), /no "\.\."/);
  const inClaim = good({
    claim: "Measured in /Users/someone/projects/thing/levels.json across 40 boards.",
  });
  assert.match(errs(inClaim), /outbound guard: path/);
});

test("ADVERSARIAL: a token-like string is rejected (secret prefix and high-entropy run)", () => {
  const key = ["sk", "ant", "AbCdEfGhIjKlMnOpQrStUv0123"].join("-");
  assert.match(
    errs(good({ claim: `Call the API with ${key} before the level loads.` })),
    /outbound guard: secret/,
  );
  const tok = "Q7x9Lm2Pz4Vt8Kw3Hn6Rb1Yc5Jd0Fs";
  assert.match(
    errs(good({ evidence: [{ ...good().evidence[0], ref: `notes/${tok}.md` }] })),
    /outbound guard/,
  );
  assert.match(
    errs(good({ claim: "Ask someone@example.com before balancing the economy each week." })),
    /email/,
  );
});

test("ADVERSARIAL: a project codename (lesson-leak inventory) in evidence.ref is rejected", () => {
  const root = makeTempDir("fk-leak-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/var/state/scope-state.json"),
    JSON.stringify({ project: { name: "Aurora Drift" } }),
  );
  const leakTokens = leakInventory(root).tokens;
  const r = good({ evidence: [{ ...good().evidence[0], ref: "docs/Aurora Drift/levels.md" }] });
  assert.match(errs(r, { leakTokens }), /names project content: "Aurora Drift" \(project\)/);
  assert.equal(validateRecord(good(), { leakTokens }).ok, true);
});

test("the git user name is caught anywhere in the record", () => {
  const r = good({ claim: "Confirmed by Pat Example after three playtests of the tray variant." });
  assert.match(errs(r, { userNames: ["Pat Example"] }), /outbound guard: user/);
});

test("THE SHIPPED STORE: every seeded record validates, sits in its own file, and ships", () => {
  const leakTokens = leakInventory(REPO_ROOT).tokens;
  const { files, records, problems } = checkStore(REPO_ROOT, { leakTokens });
  assert.deepEqual(problems, []);
  assert.ok(files > 0 && records > 0, "the seed exists");
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, ".playdreams/template-manifest.json"), "utf8"),
  );
  for (const f of storeFiles(REPO_ROOT))
    assert.ok(manifest.managed.files.includes(f), `${f} ships`);
});

test('OWNER RULE: an approved record names approvedBy "owner" and a non-empty approvedVia', () => {
  for (const over of [
    { approvedBy: "civi" },
    { approvedBy: "Owner" },
    { approvedBy: null },
    { approvedVia: "" },
    { approvedVia: null },
    { approvedVia: "field-lessons approval 2026-10-23" }, // the pre-grammar form
  ])
    assert.match(errs(good(over)), /owner-approved/, JSON.stringify(over));
  assert.deepEqual(validateRecord(good()), { ok: true, errors: [] });
  // The shipped store holds only owner-approved records.
  const { problems } = checkStore(REPO_ROOT, {});
  assert.deepEqual(
    problems.filter((p) => /owner-approved/.test(p.error)),
    [],
  );
});

test("A1: the store holds DECIDED records only; --check fails naming a nominated row", () => {
  const root = makeTempDir("fk-nominated-");
  const nominated = good({
    id: "fk-civi-mahjong-nominated-row",
    status: "nominated",
    approvedBy: null,
    approvedVia: null,
  });
  delete nominated.rev;
  delete nominated.history;
  nominated.fingerprint = fingerprintOf(nominated);
  assert.deepEqual(validateRecord(nominated).errors, [], "a well-formed nomination");
  const rel = storeRel(nominated);
  const text = `${JSON.stringify(good())}\n${JSON.stringify(nominated)}\n`;
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
  writeFileSync(join(root, STORE_INDEX), indexText({ [rel]: text }));
  const { problems } = checkStore(root, {});
  assert.deepEqual(
    problems.map((p) => [p.id, /decided records only/.test(p.error)]),
    [["fk-civi-mahjong-nominated-row", true]],
  );
  const r = spawnSync(process.execPath, [SCHEMA_CLI, "--check", "--root", root], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /fk-civi-mahjong-nominated-row: a nominated record in the store/);
  // --pending reads the project outbox, so a nominated store row is not "pending".
  const p = spawnSync(process.execPath, [SCHEMA_CLI, "--pending", "--root", root], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.match(p.stdout, /0 nomination\(s\) in the outbox/);
});

test("A2: --check fails on a store file that drifted from, or is missing in, the index", () => {
  const root = makeTempDir("fk-drift-");
  const rel = storeRel(good());
  const text = `${JSON.stringify(good())}\n`;
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
  assert.match(checkStore(root, {}).problems[0].error, /no valid .*index\.json/);
  writeFileSync(join(root, STORE_INDEX), indexText({ [rel]: `${text} ` }));
  assert.deepEqual(checkStore(root, {}).problems, [], "whitespace-only difference is normalized");
  writeFileSync(join(root, STORE_INDEX), indexText({ [rel]: "{}" }));
  assert.match(checkStore(root, {}).problems[0].error, /edited since release/);
  const gone = ".playdreams/knowledge/jen/universal/all.jsonl";
  writeFileSync(join(root, STORE_INDEX), indexText({ [rel]: text, [gone]: "{}" }));
  assert.deepEqual(checkStore(root, {}).problems, [
    { file: gone, id: "-", error: "listed in the index but missing" },
  ]);
});

test("ADVERSARIAL: a separator-variant project name anywhere in the record is rejected", () => {
  const leakTokens = [{ token: "Aurora Drift", kind: "project" }];
  for (const v of ["Aurora-Drift", "Aurora_Drift", "AuroraDrift", "aurora.drift", "AURORA DRIFT"]) {
    const r = good({ evidence: [{ ...good().evidence[0], ref: `docs/${v}/levels.md` }] });
    assert.match(errs(r, { leakTokens }), /names project content: "Aurora Drift"/, v);
  }
});
