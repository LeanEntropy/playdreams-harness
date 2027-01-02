// Revision capture (agent base/role-layer plan Task 6.1, D12, 10.2): the revision is read from the
// projected agent's marker when the work is produced, recorded against the deliverable's content
// hash, and looked up at decision time — never re-read from the marker then.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  attributionFields,
  attributionFromFlags,
  cleanAttribution,
  DELIVERABLES_CAP,
  DELIVERABLES_FILE,
  liveAttribution,
  lookupDeliverable,
  markerRevs,
  recordDeliverables,
  recordDispatchDeliverables,
  shortHash,
} from "./persona-rev.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const R1 = { role: "aaaaaaaaaaa1", base: "bbbbbbbbbbb1", deps: "ccccccccccc1" };
const R2 = { role: "aaaaaaaaaaa2", base: "bbbbbbbbbbb2", deps: "ccccccccccc2" };
const agentText = (id, r) =>
  `---\nname: ${id}\n---\n<!-- GENERATED from .playdreams/personas/${id}/agent.md role=${r.role} base=${r.base} deps=${r.deps} -- do not edit here; run \`x\` after editing the canonical. -->\n\nbody\n`;
const LEGACY =
  "---\nname: civi\n---\n<!-- GENERATED from .playdreams/personas/civi/agent.md -- do not edit here; run `x` after editing the canonical. -->\n\nbody\n";

function project() {
  const root = makeTempDir("pd-rev-");
  const w = (rel, text) => {
    nodeFs.mkdirSync(nodePath.dirname(nodePath.join(root, rel)), { recursive: true });
    nodeFs.writeFileSync(nodePath.join(root, rel), text);
  };
  return { root, w };
}

// An fs that counts reads of one path (the deliverable map).
function counting(target) {
  const n = { reads: 0 };
  const fsLike = {
    ...nodeFs,
    readFileSync(p, ...a) {
      if (nodePath.resolve(String(p)) === nodePath.resolve(target)) n.reads++;
      return nodeFs.readFileSync(p, ...a);
    },
  };
  return { fsLike, n };
}

test("markerRevs reads role/base/deps; a marker without them is legacy; no marker is null", () => {
  assert.deepEqual(markerRevs(agentText("civi", R1)), R1);
  assert.equal(markerRevs(LEGACY), "legacy");
  assert.equal(markerRevs(LEGACY.replace(/\r?\n/g, "\r\n")), "legacy");
  assert.deepEqual(markerRevs(agentText("civi", R1).replace(/\n/g, "\r\n")), R1);
  assert.equal(markerRevs("no marker here"), null);
});

test("shortHash is 12 hex over LF-normalized text", () => {
  assert.match(shortHash("a\nb"), /^[0-9a-f]{12}$/);
  assert.equal(shortHash("a\r\nb"), shortHash("a\nb"));
});

test("liveAttribution: live revs from the marker; legacy; missing agent file is unknown", () => {
  const { root, w } = project();
  assert.deepEqual(liveAttribution("civi", { root }), { revSource: "unknown" });
  w(".agents/skills/civi/role.md", agentText("civi", R1));
  assert.deepEqual(liveAttribution("civi", { root }), { revSource: "live", revs: R1 });
  w(".agents/skills/civi/role.md", LEGACY);
  assert.deepEqual(liveAttribution("civi", { root }), { revSource: "legacy" });
  assert.deepEqual(liveAttribution("nobody", { root }), { revSource: "unknown" });
});

test("work produced under R1, projection moved to R2: the lookup returns R1", () => {
  const { root, w } = project();
  w(".agents/skills/civi/role.md", agentText("civi", R1));
  w("docs/GDD.md", "# GDD v1\n");
  const rec = recordDeliverables("civi", { root, now: () => "2026-11-23T00:00:00.000Z" });
  assert.equal(rec.length, 1);
  assert.equal(rec[0].ref, `gdd@${shortHash("# GDD v1\n")}`);
  w(".agents/skills/civi/role.md", agentText("civi", R2));
  const a = lookupDeliverable("civi", "gdd", { root });
  assert.deepEqual(a, { revSource: "deliverable", revs: R1, ref: rec[0].ref });
  // a second dispatch with the same content records nothing new
  assert.equal(recordDeliverables("civi", { root }).length, 0);
});

test("a deliverable edited after the record returns unknown (with its new ref)", () => {
  const { root, w } = project();
  w(".agents/skills/civi/role.md", agentText("civi", R1));
  w("docs/GDD.md", "# GDD v1\n");
  recordDeliverables("civi", { root });
  w("docs/GDD.md", "# GDD v1, hand-edited\n");
  assert.deepEqual(lookupDeliverable("civi", "gdd", { root }), {
    revSource: "unknown",
    ref: `gdd@${shortHash("# GDD v1, hand-edited\n")}`,
  });
  nodeFs.rmSync(nodePath.join(root, "docs/GDD.md"));
  assert.deepEqual(lookupDeliverable("civi", "gdd", { root }), { revSource: "unknown" });
});

test("a legacy persona's deliverable looks up as legacy", () => {
  const { root, w } = project();
  w(".agents/skills/civi/role.md", LEGACY);
  w("docs/GDD.md", "# GDD\n");
  recordDeliverables("civi", { root });
  assert.equal(lookupDeliverable("civi", "gdd", { root }).revSource, "legacy");
});

test("a declared override file sets localRev, at record and live", () => {
  const { root, w } = project();
  w(".agents/skills/jen/role.md", agentText("jen", R1));
  w(".playdreams/var/jen/art-direction.json", "{}\n");
  w(".playdreams/var/jen/art-ethos.md", "my ethos\n");
  const live = liveAttribution("jen", { root });
  assert.match(live.localRev, /^[0-9a-f]{12}$/);
  recordDeliverables("jen", { root });
  const a = lookupDeliverable("jen", "art-direction", { root });
  assert.equal(a.revSource, "deliverable");
  assert.equal(a.localRev, live.localRev);
  assert.deepEqual(attributionFields(a), {
    revSource: "deliverable",
    ref: a.ref,
    roleRev: R1.role,
    baseRev: R1.base,
    depsRev: R1.deps,
    localRev: live.localRev,
  });
  assert.deepEqual(attributionFields(undefined), { revSource: "unknown" });
});

test("one read of the deliverable map per record and per lookup", () => {
  const { root, w } = project();
  w(".agents/skills/civi/role.md", agentText("civi", R1));
  w("docs/GDD.md", "# GDD\n");
  const { fsLike, n } = counting(nodePath.join(root, DELIVERABLES_FILE));
  recordDeliverables("civi", { root, fsLike });
  assert.equal(n.reads, 1, "no map yet: one read attempt");
  recordDeliverables("civi", { root, fsLike });
  assert.equal(n.reads, 2);
  lookupDeliverable("civi", "gdd", { root, fsLike });
  assert.equal(n.reads, 3);
});

test("the map is bounded: past the cap the oldest entries drop", () => {
  const { root, w } = project();
  w(".agents/skills/civi/role.md", agentText("civi", R1));
  for (let i = 0; i < DELIVERABLES_CAP + 5; i++) {
    w("docs/GDD.md", `# GDD ${i}\n`);
    recordDeliverables("civi", { root });
  }
  const map = JSON.parse(nodeFs.readFileSync(nodePath.join(root, DELIVERABLES_FILE), "utf8"));
  assert.equal(map.entries.length, DELIVERABLES_CAP);
  assert.equal(map.entries[0].hash, shortHash("# GDD 5\n"));
  assert.equal(lookupDeliverable("civi", "gdd", { root }).revSource, "deliverable");
});

test("recordDispatchDeliverables matches a persona dispatch name and ignores the rest", () => {
  const { root, w } = project();
  w(".agents/skills/civi/role.md", agentText("civi", R1));
  w("docs/GDD.md", "# GDD\n");
  assert.equal(recordDispatchDeliverables("general-purpose", { root }).length, 0);
  assert.equal(recordDispatchDeliverables("playdreams:civi", { root }).length, 1);
  // a corrupt map never throws
  w(DELIVERABLES_FILE, "{nope");
  w("docs/GDD.md", "# GDD 2\n");
  assert.equal(recordDispatchDeliverables("civi", { root }).length, 1);
});

test("no spawn: the module imports no child_process", () => {
  const src = nodeFs.readFileSync(
    fileURLToPath(new URL("./persona-rev.mjs", import.meta.url)),
    "utf8",
  );
  assert.doesNotMatch(src, /child_process/);
});

test("attributionFromFlags keeps well-formed telemetry agent flags and drops the rest", () => {
  const h = "0123456789ab";
  assert.deepEqual(
    attributionFromFlags({
      "rev-source": "deliverable",
      ref: "gdd@0123456789ab",
      "role-rev": h,
      "base-rev": h,
      "deps-rev": h,
      "local-rev": "nothex",
    }),
    { revSource: "deliverable", ref: "gdd@0123456789ab", roleRev: h, baseRev: h, depsRev: h },
  );
  assert.deepEqual(attributionFromFlags({ "rev-source": "guess", ref: "has space" }), {});
  assert.deepEqual(attributionFromFlags({ ref: "C:\\x\\GDD.md" }), {}, "a path is never a ref");
  assert.deepEqual(attributionFromFlags(), {});
});

test("cleanAttribution is the one validator: malformed revs, localRev, revSource and ref drop", () => {
  assert.deepEqual(
    cleanAttribution({
      revSource: "deliverable",
      revs: R1,
      ref: "gdd@0123456789ab",
      localRev: "f".repeat(12),
    }),
    { revSource: "deliverable", revs: R1, ref: "gdd@0123456789ab", localRev: "f".repeat(12) },
  );
  assert.deepEqual(
    cleanAttribution({
      revSource: "<script>",
      revs: { ...R1, deps: "not-hex" },
      ref: "/home/me/game",
      localRev: "nope",
    }),
    { revSource: "unknown" },
  );
  assert.deepEqual(cleanAttribution("x"), { revSource: "unknown" });
  assert.deepEqual(attributionFields({ revSource: "live", revs: { role: 1, base: 2, deps: 3 } }), {
    revSource: "live",
  });
});
