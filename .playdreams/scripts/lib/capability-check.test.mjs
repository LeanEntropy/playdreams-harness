import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CAPABILITY_LIMITS,
  checkContext,
  checkReport,
  guardPath,
  validateFill,
} from "./capability-check.mjs";
import { copyGuardOf } from "./capability-prose.mjs";

const TMP = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".tmp");
const SET_ID = "0123456789abcdef";
const KEY = "f".repeat(64);
const roots = [];
after(() => {
  for (const r of roots) nodeFs.rmSync(r, { recursive: true, force: true });
});

const CLEAN = {
  scope: "general",
  area: "art-studio",
  capability: "Rig-based skeletal animation for generated characters",
  approach:
    "Bakes 2D sprite sheets from 3D poses at 60fps (eight directions). Each pose is rendered from a fixed camera and trimmed to a shared frame size.",
};
const MEMBER_LINE = "return (True, False, None)";
const MEMBER_TEXT = `// keeps every limb in the same order across all baked frames of the sheet\n${MEMBER_LINE}\n`;
const LEAK_WORDS =
  "starlance style dash trails aurora drift menus nightshade glimmerwood moonwhisker rig forge quillon pipeline uses";
const words = (s) => s.toLowerCase().match(/[\p{L}]+/gu) ?? [];
const VOCAB = new Set([
  ...words(`${CLEAN.capability} ${CLEAN.approach} ${LEAK_WORDS}`),
  ...words(MEMBER_TEXT),
]);

function put(root, rel, content) {
  const p = join(root, rel);
  nodeFs.mkdirSync(dirname(p), { recursive: true });
  nodeFs.writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content));
}

/** A fixture game project named starlance with one member file and a vocabulary. */
function project() {
  nodeFs.mkdirSync(TMP, { recursive: true });
  const parent = nodeFs.mkdtempSync(join(TMP, "c4-chk-"));
  roots.push(parent);
  const root = join(parent, "starlance");
  put(root, ".git/HEAD", "ref: refs/heads/nightshade\n");
  put(root, ".git/refs/heads/nightshade", `${"a".repeat(40)}\n`);
  put(root, ".git/worktrees/w/HEAD", "ref: refs/heads/glimmerwood\n");
  put(root, ".git/config", "[core]\n\tbare = false\n[user]\n\tname = Quillon\n");
  put(root, ".playdreams/config.json", { gameDir: "Game" });
  put(root, ".playdreams/var/state/scope-state.json", { project: { name: "Aurora Drift" } });
  put(root, "Game/art/moonwhisker.png", "x");
  put(root, "Game/art/other.png", "x");
  put(root, ".playdreams/mcp-user.json", { mcpServers: { "rig-forge": { command: "node" } } });
  put(root, ".playdreams/capability-vocabulary.txt", `${[...VOCAB].join("\n")}\n`);
  put(root, ".playdreams/scripts/rig-bake.mjs", MEMBER_TEXT);
  return root;
}
const SET = { setId: SET_ID, members: [{ rel: ".playdreams/scripts/rig-bake.mjs" }] };
const ctxOf = (root, opts = {}) =>
  checkContext(root, SET, { guardFrom: "members", home: root, env: {}, ...opts });
const doc = (reports = [CLEAN]) => ({ set: SET_ID, key: KEY, reports });
const refusesWith = (res, re) =>
  assert.ok(!res.ok && res.reasons.some((r) => re.test(r)), JSON.stringify(res));

test("CAPABILITY_LIMITS matches the contract", () => {
  assert.deepEqual(CAPABILITY_LIMITS, {
    capability: [8, 120],
    approach: [40, 480],
    reports: [1, 3],
    sentences: 3,
  });
});

test("validateFill accepts the section 7 shape", () => {
  const d = doc([CLEAN, { scope: "game-specific" }]);
  assert.deepEqual(validateFill(d), { ok: true, doc: d });
});

test("validateFill refuses extra keys, a missing key and bad enums", () => {
  refusesWith(validateFill({ ...doc(), extra: 1 }), /extra/);
  refusesWith(validateFill(doc([{ ...CLEAN, file: "x" }])), /extra/);
  refusesWith(validateFill(doc([{ scope: "game-specific", area: "mcp" }])), /extra/);
  const { key, ...noKey } = doc();
  refusesWith(validateFill(noKey), /key/);
  refusesWith(validateFill({ ...doc(), set: "nothex" }), /set/);
  refusesWith(validateFill(doc([{ ...CLEAN, scope: "global" }])), /scope/);
  refusesWith(validateFill(doc([{ ...CLEAN, area: "rendering" }])), /area/);
  refusesWith(validateFill(null), /object/);
});

test("validateFill refuses lengths, multi-line capability, 4 sentences and 4 reports", () => {
  refusesWith(validateFill(doc([{ ...CLEAN, capability: "Too shrt".slice(0, 7) }])), /length/);
  refusesWith(validateFill(doc([{ ...CLEAN, capability: "a".repeat(121) }])), /length/);
  refusesWith(validateFill(doc([{ ...CLEAN, approach: "a".repeat(39) }])), /length/);
  refusesWith(validateFill(doc([{ ...CLEAN, approach: "a ".repeat(241) }])), /length/);
  refusesWith(
    validateFill(doc([{ ...CLEAN, capability: "Skeletal animation\nfor characters" }])),
    /line|control/,
  );
  const four = "One thing happens. Two things happen. Three things happen. Four things happen.";
  refusesWith(validateFill(doc([{ ...CLEAN, approach: four }])), /sentence/);
  refusesWith(validateFill(doc([CLEAN, CLEAN, CLEAN, CLEAN])), /reports/);
  refusesWith(validateFill(doc([])), /reports/);
  refusesWith(validateFill(doc([{ ...CLEAN, approach: `${CLEAN.approach}\u200b` }])), /invisible/);
});

test("a clean general text passes all six layers, guard from members and from file", () => {
  const root = project();
  const ctx = ctxOf(root);
  assert.equal(ctx.truncated, false);
  assert.ok(ctx.vocabulary.size > 10 && ctx.guard && ctx.tokens.length > 3);
  assert.deepEqual(ctx.userNames, ["Quillon"]);
  assert.deepEqual(checkReport(CLEAN, ctx), []);
  const g = copyGuardOf([MEMBER_TEXT]);
  put(root, guardPath("", SET_ID), { lines: [...g.lines], runs: [...g.runs] });
  assert.deepEqual(checkReport(CLEAN, ctxOf(root, { guardFrom: "file" })), []);
});

test("leak refusals: project name with a hyphen, branch, asset stem, repo dir, server", () => {
  const ctx = ctxOf(project());
  const cases = [
    ["Animation menus in the aurora-drift style", "Aurora Drift"],
    ["Dash trails from the nightshade work", "nightshade"],
    ["Dash trails from the glimmerwood work", "glimmerwood"],
    ["Dash trails for moonwhisker sprites", "moonwhisker"],
    ["Starlance style dash trails", "starlance"],
    ["Pipeline uses rig-forge for dash trails", "rig-forge"],
  ];
  for (const [capability, token] of cases) {
    const reasons = checkReport({ ...CLEAN, capability }, ctx);
    assert.ok(
      reasons.some((r) => r.includes("leak") && r.includes(token)),
      `${token}: ${reasons}`,
    );
  }
});

test("a truncated inventory refuses as unverifiable", () => {
  const ctx = ctxOf(project(), { budget: 1 });
  assert.equal(ctx.truncated, true);
  assert.ok(checkReport(CLEAN, ctx).some((r) => /unverifiable/.test(r)));
  assert.ok(checkReport(CLEAN, { ...ctx, truncated: false }).length === 0);
});

test("a row the scrub would alter (the git user name) refuses", () => {
  const ctx = ctxOf(project());
  const reasons = checkReport({ ...CLEAN, capability: "Quillon pipeline for dash trails" }, ctx);
  assert.ok(
    reasons.some((r) => /scrub/.test(r)),
    String(reasons),
  );
});

test("the copy guard refuses a member line at fill", () => {
  const ctx = ctxOf(project());
  const approach = `${CLEAN.approach} It ends with RETURN true,   false, none.`;
  assert.ok(checkReport({ ...CLEAN, approach }, ctx).some((r) => /copy/.test(r)));
});

test("at send a missing copy-guard file refuses", () => {
  const ctx = ctxOf(project(), { guardFrom: "file" });
  assert.equal(ctx.guard, null);
  assert.ok(checkReport(CLEAN, ctx).some((r) => /copy guard unavailable/.test(r)));
});

test("a missing vocabulary refuses", () => {
  const root = project();
  nodeFs.rmSync(join(root, ".playdreams/capability-vocabulary.txt"));
  const ctx = ctxOf(root);
  assert.equal(ctx.vocabulary, null);
  assert.ok(checkReport(CLEAN, ctx).some((r) => /vocabulary/.test(r)));
});

test("prose and schema layers run inside checkReport", () => {
  const ctx = ctxOf(project());
  const code = { ...CLEAN, approach: `${CLEAN.approach} Use result = input.replace(x).` };
  assert.ok(checkReport(code, ctx).some((r) => /character|call-syntax/.test(r)));
  assert.ok(checkReport({ ...CLEAN, area: "rendering" }, ctx).some((r) => /area/.test(r)));
});

test("checkReport also takes a wire row and checks its text fields and the whole row", () => {
  const ctx = ctxOf(project());
  const row = {
    ts: "2026-11-20T00:00:00.000Z",
    category: "capability",
    severity: "info",
    observation: `[${CLEAN.area}] ${CLEAN.capability}`,
    suggestion: `${CLEAN.approach} [cap r=${SET_ID} v=1 i=1 files=2 added=1 size=S engine=godot]`,
    fingerprint: "1".repeat(40),
    eventId: "2".repeat(64),
  };
  assert.deepEqual(checkReport(row, ctx), []);
  const leaky = { ...row, observation: "[art-studio] Starlance style dash trails" };
  assert.ok(checkReport(leaky, ctx).some((r) => /leak/.test(r)));
  assert.ok(
    checkReport({ ...row, extra: "C:\\Users\\x\\a.txt" }, ctx).some((r) => /scrub/.test(r)),
  );
});
