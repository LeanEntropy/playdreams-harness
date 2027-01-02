import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  main,
  parseDecisions,
  parseLedger,
  validateDecisions,
  validateLedger,
  workOrders,
} from "./teardown-ledger.mjs";

const HEADER = JSON.stringify({
  type: "header",
  reference: { appId: "com.example.ref", developer: "Example", version: "1.0.0" },
});
const DATA = {
  kind: "data",
  identity: "com.example.ref@1.0.0",
  ref: "config.bytes table holder row 1",
};
const VIDEO = { kind: "video", identity: "com.example.ref", clip: "clip-01", frame: 1200 };
const ledger = (...rows) => parseLedger([HEADER, ...rows.map((r) => JSON.stringify(r))].join("\n"));

test("a well-formed ledger passes", () => {
  const l = ledger(
    {
      id: "F-1",
      claim: "tray holds 4",
      tag: "extracted",
      sources: [DATA, VIDEO],
      crossCheck: "corroborated",
      value: 4,
    },
    {
      id: "F-2",
      claim: "insert next to twin",
      tag: "inferred",
      basis: "method names",
      sources: [DATA],
    },
    {
      id: "F-3",
      claim: "revive count",
      tag: "unknown",
      resolver: { kind: "video", ask: "film two revives" },
    },
  );
  assert.deepEqual(validateLedger(l), []);
});

test("a source naming another app fails (the wrong-app defect)", () => {
  const l = ledger({
    id: "F-1",
    claim: "has no special tiles",
    tag: "observed",
    sources: [{ ...VIDEO, identity: "com.other.app" }],
  });
  assert.match(validateLedger(l).join("\n"), /not the ledger reference/);
});

test("research without identity evidence fails", () => {
  const l = ledger({
    id: "F-1",
    claim: "x",
    tag: "inferred",
    basis: "blog",
    sources: [{ kind: "research", identity: "com.example.ref", url: "https://e.x" }],
  });
  assert.match(validateLedger(l).join("\n"), /identityEvidence/);
});

test("tag must agree with its sources", () => {
  const errs = validateLedger(
    ledger(
      { id: "F-1", claim: "a", tag: "extracted", sources: [VIDEO] },
      { id: "F-2", claim: "b", tag: "observed", sources: [DATA] },
      { id: "F-3", claim: "c", tag: "unknown", value: 3, resolver: { kind: "data", ask: "?" } },
      { id: "F-4", claim: "d", tag: "extracted", sources: [DATA], crossCheck: "corroborated" },
    ),
  ).join("\n");
  assert.match(errs, /extracted needs at least one data source/);
  assert.match(errs, /observed needs a video/);
  assert.match(errs, /unknown may not carry a value/);
  assert.match(errs, /corroborated needs a data source AND an observational source/);
});

test("data from an undeclared version fails; a declared refresh version passes", () => {
  const h = JSON.stringify({
    type: "header",
    reference: { appId: "com.example.ref", developer: "E", version: "1.0.0", versions: ["1.1.0"] },
  });
  const ok = parseLedger(
    `${h}\n${JSON.stringify({ id: "F-1", claim: "a", tag: "extracted", sources: [{ ...DATA, identity: "com.example.ref@1.1.0" }] })}`,
  );
  const bad = parseLedger(
    `${h}\n${JSON.stringify({ id: "F-1", claim: "a", tag: "extracted", sources: [{ ...DATA, identity: "com.example.ref@2.0.0" }] })}`,
  );
  assert.deepEqual(validateLedger(ok), []);
  assert.match(validateLedger(bad).join("\n"), /not a declared reference version/);
});

test("decisions resting only on unknowns fail; missing ids fail", () => {
  const l = ledger(
    { id: "F-1", claim: "a", tag: "extracted", sources: [DATA] },
    { id: "F-2", claim: "b", tag: "unknown", resolver: { kind: "video", ask: "film it" } },
  );
  const md =
    "| Decision | Findings | Owner |\n|---|---|---|\n| D-1 adopt | F-1 | Civi |\n| D-2 guess | F-2 | Civi |\n| D-3 typo | F-9 | Jen |\n| D-4 none | - | Dani |";
  const { errors } = validateDecisions(parseDecisions(md), l.entries);
  const all = errors.join("\n");
  assert.match(all, /D-2 guess.*only on unknown/);
  assert.match(all, /F-9 is not in the ledger/);
  assert.match(all, /D-4 none.*cites no finding/);
  assert.ok(!all.includes("D-1 adopt"));
});

test("a defer verdict may rest on an unknown", () => {
  const l = ledger({
    id: "F-2",
    claim: "b",
    tag: "unknown",
    resolver: { kind: "video", ask: "film it" },
  });
  const md = [
    "| Decision | Findings | Verdict |",
    "|---|---|---|",
    "| D-1 wait | F-2 | defer |",
    "| D-2 go | F-2 | adopt |",
  ].join("\n");
  const { errors } = validateDecisions(parseDecisions(md), l.entries);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /D-2 go/);
});

test("work orders route each track's gaps to the other track", () => {
  const l = ledger(
    { id: "F-1", claim: "hold count", tag: "extracted", sources: [DATA] },
    { id: "F-2", claim: "fly time", tag: "observed", sources: [VIDEO] },
    {
      id: "F-3",
      claim: "insertion rule",
      tag: "unknown",
      resolver: { kind: "video", ask: "tap A,B,C then A's twin" },
    },
  );
  const o = workOrders(l.entries);
  assert.deepEqual(
    o.video.map((x) => x.id),
    ["F-1", "F-3"],
  );
  assert.deepEqual(
    o.data.map((x) => x.id),
    ["F-2"],
  );
});

test("user-specified needs an owner source", () => {
  const errs = validateLedger(
    ledger({ id: "F-1", claim: "portrait only", tag: "user-specified", sources: [DATA] }),
  );
  assert.match(errs.join("\n"), /user-specified needs an owner source/);
  const ok = ledger({
    id: "F-1",
    claim: "portrait only",
    tag: "user-specified",
    sources: [{ kind: "owner", note: "said so", date: "2026-09-30" }],
  });
  assert.deepEqual(validateLedger(ok), []);
});

// FAIL CLOSED: the ledger never validates while the workflow is off or unconfirmed.
function project({ enabled, confirmed }) {
  const root = makeTempDir("teardown-ledger-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    JSON.stringify({ referenceTeardown: { enabled } }),
  );
  const dir = join(root, "td");
  mkdirSync(dir);
  const good = [
    HEADER,
    JSON.stringify({ id: "F-1", claim: "a", tag: "extracted", sources: [DATA] }),
  ].join("\n");
  writeFileSync(join(dir, "ledger.jsonl"), good);
  const researchOnly = {
    confirmedBy: "Owner",
    confirmedAt: "2026-09-30T00:00:00Z",
    verbatim: "Yes, research only",
  };
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify(confirmed ? { researchOnly, files: [] } : { files: [] }),
  );
  return { root, ledgerPath: join(dir, "ledger.jsonl") };
}
const quiet = { log() {}, error() {} };

test("disabled workflow: the ledger refuses to validate", () => {
  const p = project({ enabled: false, confirmed: true });
  try {
    assert.equal(main(["--ledger", p.ledgerPath], quiet, { cwd: p.root }), 1);
  } finally {
    rmSync(p.root, { recursive: true, force: true });
  }
});

test("no research-only confirmation: the ledger refuses; confirmed: it validates", () => {
  const off = project({ enabled: true, confirmed: false });
  const on = project({ enabled: true, confirmed: true });
  try {
    assert.equal(main(["--ledger", off.ledgerPath], quiet, { cwd: off.root }), 1);
    assert.equal(main(["--ledger", on.ledgerPath], quiet, { cwd: on.root }), 0);
  } finally {
    rmSync(off.root, { recursive: true, force: true });
    rmSync(on.root, { recursive: true, force: true });
  }
});
