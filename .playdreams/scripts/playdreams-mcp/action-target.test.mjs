// The tool registry's write-target contract (plan 2026-11-18 §9.3): every studio_* / art_* entry
// declares a scope, every write entry a target class, and every write TOOL's MCP inputSchema lists
// `workdir` as required (optional only in a project without git) while entry.schema never does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIONS, structuralProblems, toolsFor } from "./action-registry.mjs";
import { scopeProblems, targetClass } from "./action-target.mjs";

const WRITES = [
  "art_approve_clean",
  "art_approve_take",
  "art_build_sheet",
  "art_cancel",
  "art_delete",
  "art_export",
  "art_extract",
  "art_generate_image",
  "art_generate_take",
  "art_import_version",
  "art_reclean",
  "art_register",
  "art_retake",
  "art_save_selection",
  "art_trash_empty",
  "art_trash_restore",
  "char_draft",
  "char_extension_preview",
  "char_face_clip",
  "char_face_pose",
  "char_job",
  "char_job_cancel",
  "char_job_review",
  "char_publish",
  "char_request",
  "char_select",
  "char_sketchfab_import",
  "studio_sprite_add_state",
  "studio_sprite_adopt",
  "studio_sprite_export",
  "studio_sprite_open",
  "studio_sprite_resample",
  "studio_sprite_save",
  "studio_sprites_open",
  "studio_work_on",
];

test("every entry declares a scope; exactly the plan's write tools are writes, each with a class", () => {
  assert.deepEqual(scopeProblems(ACTIONS), []);
  const writes = ACTIONS.filter((e) => e.scope === "write")
    .map((e) => e.name)
    .sort();
  assert.deepEqual(writes, WRITES);
  const cls = (name, args = {}) =>
    targetClass(
      ACTIONS.find((e) => e.name === name),
      args,
    );
  for (const n of [
    "art_approve_take",
    "art_reclean",
    "art_register",
    "art_export",
    "art_import_version",
    "art_delete",
  ])
    assert.equal(cls(n), "checkout", n);
  for (const n of [
    "art_extract",
    "art_generate_image",
    "art_generate_take",
    "art_retake",
    "art_cancel",
    "art_trash_empty",
    "studio_work_on",
  ])
    assert.equal(cls(n), "store", n);
  assert.equal(cls("studio_sprites_open", { mode: "sheet", keep: [0] }), "checkout");
  assert.equal(cls("studio_sprites_open", { mode: "sheet" }), "store");
  assert.equal(cls("studio_sprites_open", { mode: "clip" }), "store");
});

test("write tools require workdir in the MCP inputSchema only; read tools never require it", () => {
  const tools = toolsFor({ forward: async () => ({}) });
  // Read entries that own an OPTIONAL workdir, passed through their args: studio_open (the tab's
  // edit target, plan 2026-11-18 §10) and the take reads (that checkout's clean set and rev, §9.6).
  const ownsWorkdir = new Set(["studio_open", "art_test_seam", "art_test_alpha"]);
  for (const t of tools) {
    const e = ACTIONS.find((a) => a.name === t.name);
    assert.equal(
      Boolean(e.schema.properties?.workdir),
      ownsWorkdir.has(t.name),
      `${t.name} entry.schema`,
    );
    if (e.scope === "write") {
      assert.ok(t.inputSchema.properties.workdir, t.name);
      assert.ok(t.inputSchema.required.includes("workdir"), `${t.name} requires workdir`);
    } else {
      assert.equal(Boolean(t.inputSchema.properties.workdir), ownsWorkdir.has(t.name), t.name);
      assert.equal((t.inputSchema.required ?? []).includes("workdir"), false, t.name);
    }
  }
  // A project without git has one root: workdir is listed but optional.
  for (const t of toolsFor({ forward: async () => ({}), git: false }))
    if (ACTIONS.find((a) => a.name === t.name).scope === "write")
      assert.equal((t.inputSchema.required ?? []).includes("workdir"), false, t.name);
});

test("the structural check fails an entry without scope, a write without class, a schema workdir", () => {
  const base = {
    name: "art_spy",
    kind: "domain",
    paid: false,
    destructive: false,
    button: false,
    description: "spy",
    schema: { type: "object", properties: {}, additionalProperties: false },
    handler: () => ({}),
  };
  const probs = (e) => scopeProblems([e]).join("\n");
  assert.match(probs(base), /art_spy declares no scope/);
  assert.match(probs({ ...base, scope: "write" }), /art_spy is a write entry with no target class/);
  assert.equal(probs({ ...base, scope: "write", target: "store" }), "");
  const withWorkdir = {
    ...base,
    scope: "write",
    target: "checkout",
    schema: { ...base.schema, properties: { workdir: { type: "string" } } },
  };
  assert.match(probs(withWorkdir), /lists workdir in entry.schema/);
  const s = structuralProblems({ actions: [base], tools: ["art_spy"], pageText: "" }).join("\n");
  assert.match(s, /art_spy declares no scope/, "structuralProblems carries the scope rules");
});

test("a write tool runs in process while no studio host answers; a read tool reports offline", async () => {
  const offline = async () => {
    throw Object.assign(new Error("down"), { code: "NO_HOST" });
  };
  const seen = [];
  const local = async (name, args) => {
    seen.push({ name, args });
    return { ok: true, ran: "local" };
  };
  const tools = new Map(toolsFor({ forward: offline, local }).map((t) => [t.name, t]));
  const w = await tools
    .get("art_register")
    .handler({ path: "art/x.png", workdir: "/w", chat_id: "c1" });
  assert.deepEqual(w, { ok: true, ran: "local" });
  assert.deepEqual(seen, [{ name: "art_register", args: { path: "art/x.png", workdir: "/w" } }]);
  const r = await tools.get("art_list").handler({});
  assert.equal(r.isError, true);
  assert.equal(seen.length, 1, "a read tool never runs locally");
});
