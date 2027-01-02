// Cross-project recurrence (`--promotions`): grouped by fingerprint across project IDENTITIES, and
// DECORRELATED — two identities whose entries all land within a day are one project seen twice.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  independentProjects,
  promotionGroups,
  RECURRENCE_DECORRELATION_MS,
  renderPromotions,
} from "./insights-lifecycle.mjs";

const row = (identity, ts, over = {}) => ({
  scope: "this-project",
  category: "friction",
  observation: "the same thing",
  project: `${identity}-dir`,
  projectIdentity: identity,
  ts,
  ...over,
});
const text = (rows) => rows.map((r) => JSON.stringify(r)).join("\n");

test("--promotions groups this-project insights by fingerprint across project IDENTITIES", () => {
  // Three directories, two identities: `aurora` was cloned to a second dir, and its two rows must
  // count ONCE — the false recurrence the identity field exists to prevent.
  const rows = [
    row("aurora", "2026-08-01T10:00:00Z", { project: "a1" }),
    row("aurora", "2026-08-02T10:00:00Z", { project: "a2", observation: "The Same Thing!" }),
    row("borealis", "2026-08-20T10:00:00Z"),
    row("borealis", "2026-08-20T10:00:00Z", { category: "gotcha", observation: "seen once only" }),
    row("borealis", "2026-08-20T10:00:00Z", {
      scope: "any-project",
      observation: "already general",
    }),
  ];
  const groups = promotionGroups(text(rows));
  assert.equal(groups.length, 1, "only the finding seen in 2+ identities is a candidate");
  assert.deepEqual(groups[0].projects, ["aurora", "borealis"]);
  assert.equal(groups[0].count, 3);
  assert.equal(groups[0].independent, 2);
  assert.deepEqual(
    promotionGroups(text(rows.slice(0, 2))),
    [],
    "a clone of ONE project is not two",
  );
  const out = renderPromotions(text(rows)).join("\n");
  assert.match(out, /1 promotion candidate\(s\)/);
  assert.match(out, /2 projects \(aurora, borealis\), 3 entries/);
  assert.match(renderPromotions("").join("\n"), /no cross-project recurrence/);
});

test("same-day decorrelation: two identities within 24h are ONE project; >24h apart or 3+ count", () => {
  assert.equal(RECURRENCE_DECORRELATION_MS, 86_400_000);
  const day0 = "2026-09-01T09:00:00Z";
  // A reinstall that changed the project name: two identities, minutes apart.
  const pair = [row("aurora", day0), row("aurora-2", "2026-09-01T09:40:00Z")];
  assert.deepEqual(promotionGroups(text(pair)), [], "a same-day pair is a clone, not recurrence");
  // Exactly 24h is still "within"; a minute more is independent.
  assert.deepEqual(promotionGroups(text([row("a", day0), row("b", "2026-09-02T09:00:00Z")])), []);
  const apart = promotionGroups(text([row("a", day0), row("b", "2026-09-02T09:00:01Z")]));
  assert.equal(apart.length, 1);
  assert.equal(apart[0].independent, 2);
  // The EARLIEST entry per identity is what is compared: a late second row does not separate them.
  const late = [row("a", day0), row("b", "2026-09-01T10:00:00Z"), row("b", "2026-09-09T10:00:00Z")];
  assert.deepEqual(promotionGroups(text(late)), []);
  // Three identities on one day are not a clone pair — they count.
  const triple = [row("a", day0), row("b", day0), row("c", day0)];
  assert.equal(promotionGroups(text(triple))[0].independent, 3);
  // A row with no timestamp cannot prove separation: correlated by default.
  assert.deepEqual(
    promotionGroups(text([row("a", undefined), row("b", "2026-09-09T10:00:00Z")])),
    [],
  );
  assert.equal(
    independentProjects(
      new Map([
        ["a", Number.NaN],
        ["b", 0],
      ]),
    ),
    1,
  );
  assert.equal(independentProjects(new Map([["a", 0]])), 1);
  assert.equal(independentProjects(new Map()), 0);
});
