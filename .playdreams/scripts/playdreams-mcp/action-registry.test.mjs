import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ACTIONS, invoke, MODEL_ONLY, structuralProblems, toolsFor } from "./action-registry.mjs";
import { createApprovals } from "./approvals.mjs";
import { jenTools } from "./jen-tools.mjs";
import { createLinkClient } from "./link-client.mjs";
import { mailboxTools } from "./mailbox-tools.mjs";
import { startServer } from "./server.mjs";
import { inProcessWorkerFactory } from "./studio-app.mjs";
import {
  httpRequest,
  ignoredStoreDeps,
  makeProject,
  pageHeaders,
  rpcPipes,
  serveRoutes,
} from "./studio-testkit.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAME_RE = /^(studio|art|char)_[a-z_]+$/;

/** The shell module plus every page asset: where `data-action="<name>"` must appear. */
function pageText() {
  const dir = join(SCRIPTS, "sprite-studio-assets");
  const files = readdirSync(dir).filter((f) => /\.(js|html)$/.test(f) && !f.includes(".test."));
  // The header nav (with its studio_navigate links) is rendered from studio-nav.mjs.
  const shell = ["sprite-studio-shell.mjs", "studio-nav.mjs"].map((f) => join(SCRIPTS, f));
  return [...shell, ...files.map((f) => join(dir, f))]
    .map((p) => readFileSync(p, "utf8"))
    .join("\n");
}

/**
 * The studio/art/char tools the real server lists. The project uses Characters (one character
 * under art/characters), has a (fake) Sketchfab key in its .env and one studio extension, so every
 * char_ tool is listed.
 */
async function serverToolNames() {
  const pipes = rpcPipes();
  const root = makeProject();
  mkdirSync(join(root, "art", "characters", "fox"), { recursive: true });
  writeFileSync(join(root, "art", "characters", "fox", "character.json"), "{}");
  writeFileSync(join(root, [".", "env"].join("")), "SKETCHFAB_API_KEY=fake-token-for-test\n");
  const extension = join(root, ".playdreams", "studio-extensions", "local-coat");
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(extension, "extension.json"), "{}");
  const srv = await startServer({
    root,
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    studio: { spawnWorker: inProcessWorkerFactory({ storeDeps: ignoredStoreDeps }) },
  });
  try {
    await pipes.init();
    const { tools } = (await pipes.call("tools/list", {})).result;
    return tools.map((t) => t.name).filter((n) => /^(studio|art|char)_/.test(n));
  } finally {
    pipes.input.end();
    await srv.done;
  }
}

const spyEntry = (over = {}) => ({
  name: "studio_spy",
  kind: "ui",
  scope: "read",
  paid: false,
  destructive: false,
  description: "test spy",
  schema: {
    type: "object",
    properties: { ids: { type: "array", items: { type: "string" } } },
    required: ["ids"],
    additionalProperties: false,
  },
  ...over,
});

// The session groups (server.mjs registers them beside the action tools): the Jen session tools
// (9f818e0f) and the mailbox's studio_route (a4d05096) manage Claude sessions and the chat queue,
// not the page, so they have no registry entry, button or host-worker handler. Derived from the
// factories, and pinned, so a new session tool is a deliberate decision and any other studio_/art_
// tool without an entry still fails the orphan rule.
function sessionToolNames() {
  const stub = () => {
    throw new Error("definitions only");
  };
  const runtime = { chat: stub, action: stub };
  return [
    ...jenTools({ root: null, runtime, open: stub, close: stub }),
    ...mailboxTools({ runtime }),
  ]
    .map((t) => t.name)
    .filter((n) => /^(studio|art)_/.test(n))
    .sort();
}

test("the four structural rules hold for the shipped registry", async () => {
  const session = sessionToolNames();
  assert.deepEqual(session, [
    "studio_jen_close",
    "studio_jen_open",
    "studio_jen_status",
    "studio_route",
  ]);
  const tools = (await serverToolNames()).filter((n) => !session.includes(n));
  assert.ok(tools.includes("studio_open") && tools.includes("studio_state"), tools.join(","));
  assert.ok(ACTIONS.length >= tools.length);
  const problems = structuralProblems({ actions: ACTIONS, tools, pageText: pageText() });
  assert.deepEqual(problems, []);
});

test("each structural rule detects its own violation", () => {
  const ok = spyEntry({ handler: () => ({}) });
  const page = 'x <button data-action="studio_spy">';
  assert.deepEqual(
    structuralProblems({ actions: [ok], tools: ["studio_spy"], pageText: page }),
    [],
  );
  const two = structuralProblems({
    actions: [ok],
    tools: ["studio_spy", "studio_spy"],
    pageText: page,
  });
  assert.match(two.join("\n"), /studio_spy maps to 2 tools/);
  const orphan = structuralProblems({
    actions: [ok],
    tools: ["studio_spy", "art_x"],
    pageText: page,
  });
  assert.match(orphan.join("\n"), /art_x has no registry entry/);
  const noButton = structuralProblems({ actions: [ok], tools: ["studio_spy"], pageText: "" });
  assert.match(noButton.join("\n"), /studio_spy has no data-action element/);
  const paid = spyEntry({ name: "art_spy", paid: true, handler: () => ({}) });
  const noQuote = structuralProblems({
    actions: [paid],
    tools: ["art_spy"],
    pageText: 'data-action="art_spy"',
  });
  assert.match(noQuote.join("\n"), /art_spy is paid but defines no quote/);
  const carve = spyEntry({ button: false, handler: () => ({}) });
  const unpinned = structuralProblems({ actions: [carve], tools: ["studio_spy"], pageText: "" });
  assert.match(unpinned.join("\n"), /studio_spy has no button but is not in MODEL_ONLY/);
});

test("model-only entries are exactly the pinned set, each with a reason", () => {
  assert.deepEqual([...MODEL_ONLY.keys()].sort(), [
    "art_delete",
    "art_extract",
    "art_generate_image",
    "art_import_version",
    "art_lineage",
    "art_list",
    "art_quote",
    "art_register",
    "art_retake",
    "art_show",
    "art_test_alpha",
    "art_test_overlay",
    "art_test_play",
    "art_test_seam",
    "art_test_size",
    "art_trash_empty",
    "art_trash_list",
    "art_trash_restore",
    "char_draft",
    "char_extension_preview",
    "char_extensions",
    "char_face_clip",
    "char_face_info",
    "char_face_pose",
    "char_job",
    "char_job_cancel",
    "char_job_review",
    "char_job_status",
    "char_lineage",
    "char_list",
    "char_publish",
    "char_request",
    "char_request_status",
    "char_select",
    "char_show",
    "char_sketchfab_import",
    "char_sketchfab_search",
    "char_validate",
    "studio_open",
    "studio_screenshot",
    "studio_settings_get",
    "studio_settings_set",
    "studio_state",
  ]);
  for (const e of ACTIONS.filter((a) => a.button === false)) {
    assert.ok(MODEL_ONLY.has(e.name), e.name);
    assert.ok(MODEL_ONLY.get(e.name).length > 20, `${e.name} needs a reason`);
  }
});

test("tool names are unique and match ^(studio|art|char)_[a-z_]+$", () => {
  const names = toolsFor({ forward: async () => ({}) }).map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  assert.equal(names.length, ACTIONS.length);
  assert.ok(names.includes("studio_open") && names.includes("studio_state"), names.join(","));
  for (const n of names) assert.match(n, NAME_RE);
  for (const e of ACTIONS) assert.ok(["ui", "domain"].includes(e.kind), `${e.name} kind`);
});

test("schemas reject unknown fields", async () => {
  for (const e of ACTIONS) {
    assert.equal(e.schema.additionalProperties, false, `${e.name} schema is open`);
    await assert.rejects(
      invoke(e.name, { bogus_field: 1 }, { via: "mcp" }, { deps: {} }),
      (err) => err.status === 400 && err.code === "BAD_ARGS" && /bogus_field/.test(err.message),
      e.name,
    );
  }
  const spy = spyEntry({ handler: () => ({ ran: true }) });
  const env = { actions: [spy] };
  await assert.rejects(invoke("studio_spy", { ids: [1] }, { via: "mcp" }, env), /BAD_ARGS|ids/);
  await assert.rejects(invoke("studio_spy", {}, { via: "mcp" }, env), /ids/);
  assert.deepEqual(await invoke("studio_spy", { ids: ["a"] }, { via: "mcp" }, env), { ran: true });
});

test("invoke from a button and from a tool reach the same handler", async () => {
  const seen = [];
  const spy = spyEntry({
    handler: (args, _deps, meta) => {
      seen.push({ via: meta.via, ids: args.ids, chatId: meta.chatId ?? null });
      return { ok: true };
    },
  });
  const s = await serveRoutes({ invoke: (n, a, m) => invoke(n, a, m, { actions: [spy] }) });
  const link = createLinkClient({
    port: s.port,
    token: s.ctx.token,
    generation: s.ctx.generation,
    link: { linkId: "lnk_test", pid: process.pid },
  });
  try {
    const button = await httpRequest(s.port, {
      method: "POST",
      path: "/api/action/studio_spy",
      headers: pageHeaders(s),
      body: { ids: ["b1"] },
    });
    assert.equal(button.status, 200, button.text);
    await link.register();
    const [tool] = toolsFor({ actions: [spy], forward: (n, a, m) => link.action(n, a, m) });
    const r = await tool.handler({ ids: ["t1"] }, {});
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(seen, [
      { via: "ui", ids: ["b1"], chatId: null },
      { via: "mcp", ids: ["t1"], chatId: null },
    ]);
  } finally {
    link.stop();
    await s.close();
  }
});

test("a paid entry never runs its handler without approvals", async () => {
  let ran = 0;
  const paid = spyEntry({
    name: "art_spy",
    paid: true,
    quote: () => ({ usd: 0.04, model: "m", count: 1 }),
    handler: () => {
      ran++;
      return { done: true };
    },
  });
  const args = { ids: ["a"] };
  await assert.rejects(
    invoke("art_spy", args, { via: "mcp" }, { actions: [paid] }),
    (e) => e.status === 403 && e.code === "APPROVAL_UNAVAILABLE",
  );
  const pending = { status: "needs_confirmation", requestId: "req_1" };
  const asked = [];
  const approvals = {
    check: async (q) => {
      asked.push(q.entry.name);
      return pending;
    },
  };
  assert.deepEqual(
    await invoke("art_spy", args, { via: "ui" }, { actions: [paid], approvals }),
    pending,
  );
  assert.equal(ran, 0);
  approvals.check = async () => ({ status: "approved", requestId: "req_1" });
  assert.deepEqual(await invoke("art_spy", args, { via: "mcp" }, { actions: [paid], approvals }), {
    done: true,
  });
  assert.equal(ran, 1);
  assert.deepEqual(asked, ["art_spy"]);
});

test("a paid entry with resolve: the gate sees the plan digest and the handler gets the stored plan", async () => {
  let plan = { prompt: "v1" };
  const seen = [];
  const resolved = [];
  const paid = spyEntry({
    name: "art_spy",
    paid: true,
    quote: () => ({ usd: 0.04, model: "m", count: 1 }),
    resolve: async (a) => {
      resolved.push(a);
      return { plan, planDigest: plan.prompt === "v1" ? "a".repeat(64) : "b".repeat(64) };
    },
    handler: (_a, _d, meta) => {
      seen.push(meta);
      return { done: true };
    },
  });
  const approvals = createApprovals({ pageKey: "p".repeat(64) });
  const run = (args, meta = { via: "mcp" }) =>
    invoke("art_spy", args, meta, { actions: [paid], approvals });
  await assert.rejects(run({ ids: 1 }), (e) => e.code === "BAD_ARGS");
  assert.equal(resolved.length, 0, "resolve runs after validation");
  const q = await run({ ids: ["a"] });
  assert.equal(q.status, "needs_confirmation");
  approvals.decide(q.requestId, { decision: "approve" });
  plan = { prompt: "v2" };
  const drifted = await run({ ids: ["a"], approval_request: q.requestId });
  assert.equal(drifted.code, "PLAN_CHANGED", JSON.stringify(drifted));
  assert.equal(seen.length, 0, "a drifted plan never reaches the handler");
  plan = { prompt: "v1" };
  const forged = { via: "mcp", plan: { prompt: "forged" }, planDigest: "c".repeat(64) };
  assert.deepEqual(await run({ ids: ["a"], approval_request: q.requestId }, forged), {
    done: true,
  });
  assert.deepEqual(seen[0].plan, { prompt: "v1" }, "the handler runs the resolved plan");
  assert.equal(seen[0].planDigest, "a".repeat(64));
});

test("an entry without resolve gives the gate no plan digest", async () => {
  const metas = [];
  const paid = spyEntry({
    name: "art_spy",
    paid: true,
    quote: () => ({ usd: 0.04, model: "m", count: 1 }),
    handler: () => ({}),
  });
  const approvals = { check: async (q) => metas.push(q.meta) && { status: "approved" } };
  await invoke(
    "art_spy",
    { ids: [] },
    { via: "mcp", planDigest: "x" },
    { actions: [paid], approvals },
  );
  assert.equal(metas[0].planDigest, undefined);
  assert.equal(metas[0].plan, undefined);
});

test("the button route refuses a model-only entry and an unknown name", async () => {
  const e = spyEntry({ button: false, handler: () => ({}) });
  await assert.rejects(
    invoke("studio_spy", { ids: [] }, { via: "ui" }, { actions: [e] }),
    (x) => x.status === 404,
  );
  await assert.rejects(
    invoke("studio_nope", {}, { via: "mcp" }, { actions: [e] }),
    (x) => x.code === "UNKNOWN_ACTION",
  );
  await assert.rejects(
    invoke("studio_spy", { ids: [] }, { via: "x" }, { actions: [e] }),
    (x) => x.code === "BAD_VIA",
  );
});

test("a tool whose host is unreachable answers its offline result or an error", async () => {
  const down = async () => {
    throw Object.assign(new Error("down"), { code: "NO_HOST" });
  };
  const tools = toolsFor({ forward: down });
  const state = tools.find((t) => t.name === "studio_state");
  assert.deepEqual(await state.handler({}, {}), { tabs: [] });
  const open = tools.find((t) => t.name === "studio_open");
  const r = await open.handler({}, {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /studio is not running/);
});
