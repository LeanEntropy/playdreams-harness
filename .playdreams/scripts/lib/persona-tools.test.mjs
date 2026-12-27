// Tool expansion from capability grants (agent base/role-layer plan D8, Task 3.2): for every persona
// and variant the expansion keeps its proven size and is what the projected agent carries; a
// read-only grant never yields a write tool; no mcp__playdreams__ glob; deterministic order; and
// the committed local-tools.json snapshot equals the live server's local listing.
//   UPDATE_GOLDEN=1 node --test .playdreams/scripts/lib/persona-tools.test.mjs   refresh the snapshot
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { startServer } from "../playdreams-mcp/server.mjs";
import { inProcessWorkerFactory } from "../playdreams-mcp/studio-app.mjs";
import { ignoredStoreDeps, makeProject, rpcPipes } from "../playdreams-mcp/studio-testkit.mjs";
import { LOCAL_GROUPS } from "./pd-tool-names.mjs";
import {
  expandTools,
  LOCAL_TOOLS_REL,
  readToolInputs,
  resolveTools,
  validateCapabilities,
} from "./persona-tools.mjs";

const SUBJECTS = [
  ["civi", null, "civi"],
  ["jen", null, "jen"],
  ["dani", null, "dani"],
  ["jen", "web", "jen-web"],
  ["jen", "art", "jen-art"],
];
// The engine server's mutating tools (persona-engine-access.test.mjs's list).
const WRITE_TOOLS = [
  "add_input_action",
  "add_node_to_scene",
  "connect_signal",
  "create_resource",
  "create_scene",
  "instance_scene",
  "register_autoload",
  "remove_node_from_scene",
  "set_collision_layers",
  "set_node_property",
  "set_project_setting",
];

const inputs = () => readToolInputs({ root: HARNESS_ROOT });
// The tool count per subject when the migration proved each expansion equal to the set of the
// pre-migration tools (Task 3.2/3.5; the upgrade matrix's frozen baseline keeps pinning the set). A
// grant change edits this table deliberately. M6.3 retired validate_gdscript: civi and jen each
// lost its three ids (playdreams godot_ + both pd-godot-engineering spellings). The civcharts grant
// added civcharts_get to every persona and variant. Civi's Framelink grant narrowed from the two
// server globs to the two get_figma_data spellings (read-only), so its count is unchanged.
// Server grants now emit only the .mcp.json key spelling: civi -1, jen -1 (mcp__framelink_figma__*).
// 6.10 added ToolSearch to the web Jen (its MCP grants need it, see the ToolSearch test below).
// M3.2 retired the legacy pd-* spellings: civi -30, jen -26, dani -6, jen-web -2 (unified only).
// Character Studio Task 7 granted Jen the char group: listed only with character data (the harness
// root has none), so these counts hold; the test at the end pins Jen +17 with the facts on.
const COUNTS = { civi: 33, jen: 79, dani: 20, "jen-web": 14, "jen-art": 65 };

// Claude Code defers MCP tools behind ToolSearch: only their names load. An allowlist that grants an
// mcp__ tool without ToolSearch cannot defer, so every granted MCP schema loads in full at start.
test("every persona and variant that grants an mcp__ tool also grants ToolSearch", () => {
  const i = inputs();
  const offenders = [];
  for (const [id, entry] of Object.entries(i.capabilities.roles))
    for (const variant of [null, ...Object.keys(entry.variants ?? {})]) {
      const got = resolveTools({ id, variant, inputs: i });
      if (got.some((t) => t.startsWith("mcp__")) && !got.includes("ToolSearch"))
        offenders.push(variant ? `${id}-${variant}` : id);
    }
  assert.deepEqual(offenders, [], "add ToolSearch to their tools in personas/capabilities.json");
});

for (const [id, variant, name] of SUBJECTS) {
  test(`${name}: the expansion has no duplicate and the proven size`, () => {
    const got = resolveTools({ id, variant, inputs: inputs() });
    assert.equal(new Set(got).size, got.length, "no duplicate tool");
    assert.equal(got.length, COUNTS[name]);
  });
}

test("each persona's projected agent carries exactly its expansion", () => {
  for (const [id, variant] of SUBJECTS.filter(([, v]) => !v)) {
    const p = join(HARNESS_ROOT, ".claude", "agents", `${id}.md`);
    const text = nodeFs.existsSync(p) ? nodeFs.readFileSync(p, "utf8") : "";
    if (!text.includes(`GENERATED from .playdreams/personas/${id}/agent.md `)) continue;
    const line = text.split(/\r?\n/).find((l) => l.startsWith("tools: "));
    assert.equal(line, `tools: ${resolveTools({ id, variant, inputs: inputs() }).join(",")}`);
  }
});

test("the shipped capabilities validate against the catalogue and the local snapshot", () => {
  const i = inputs();
  assert.deepEqual(validateCapabilities(i.capabilities, i), []);
});

test("a read-only grant yields no write tool and only readOnlyHint:true tools", () => {
  const i = inputs();
  const hint = new Map(i.catalogue.map((t) => [t.name, t.annotations?.readOnlyHint === true]));
  const got = expandTools({ grants: [{ groups: ["godot"], mode: "read-only" }] }, i);
  assert.ok(got.length > 0);
  for (const t of got) {
    assert.ok(!WRITE_TOOLS.some((w) => t.endsWith(`__${w}`) || t.endsWith(`godot_${w}`)), t);
    assert.ok(!t.includes("*"), `a read-only grant is enumerated: ${t}`);
    const unified = t.startsWith("mcp__playdreams__") ? t.slice("mcp__playdreams__".length) : null;
    if (unified) assert.equal(hint.get(unified), true, `${unified} lacks readOnlyHint: true`);
  }
});

test("a tool without readOnlyHint is a write: read-only on its group selects none of it", () => {
  const i = inputs();
  const got = expandTools({ grants: [{ groups: ["assets"], mode: "read-only" }] }, i);
  assert.deepEqual(got, []); // assets_* carry no pinned annotations
});

test("no expansion emits a mcp__playdreams__ glob, and the order is deterministic", () => {
  for (const [id, variant] of SUBJECTS) {
    const a = resolveTools({ id, variant, inputs: inputs() });
    const b = resolveTools({ id, variant, inputs: inputs() });
    assert.deepEqual(a, b);
    assert.deepEqual(
      a.filter((t) => t.startsWith("mcp__playdreams__") && t.includes("*")),
      [],
    );
  }
});

test("validation names unknown keys, a bad mode, a read-only or PlayDreams server, an unknown tool", () => {
  const i = inputs();
  const doc = (grants) => ({ version: 1, roles: { x: { tools: ["Read"], grants } } });
  const errs = (g) => validateCapabilities(doc(g), i).join("\n");
  assert.match(errs([{ server: "a", mode: "all", extra: 1 }]), /unknown key "extra"/);
  assert.match(errs([{ server: "a", mode: "some" }]), /mode/);
  assert.match(errs([{ server: "framelink-figma", mode: "read-only" }]), /read-only/);
  assert.match(errs([{ server: "pd-asset-bank", mode: "all" }]), /groups: \["assets"\]/);
  assert.match(errs([{ server: "pd_gdk", mode: "all" }]), /PlayDreams server/);
  assert.match(errs([{ server: "a", mode: "all", aliases: ["b"] }]), /unknown key "aliases"/);
  assert.match(errs([{ tool: "nope_tool" }]), /unknown tool "nope_tool"/);
  assert.match(errs([{ groups: ["nope"], mode: "all" }]), /unknown group "nope"/);
  assert.throws(
    () => expandTools({ tools: ["Read"], grants: [{ tool: "nope_tool" }] }, i),
    /nope_tool/,
  );
});

test("readToolInputs: a corrupt capabilities.json throws, naming the file (fsLike)", () => {
  const fsLike = {
    readFileSync(p, enc) {
      if (String(p).replaceAll("\\", "/").endsWith("personas/capabilities.json")) return "{ bad";
      return nodeFs.readFileSync(p, enc);
    },
  };
  assert.throws(() => readToolInputs({ fsLike, root: HARNESS_ROOT }), /capabilities\.json/);
  assert.throws(() => resolveTools({ id: "nobody", inputs: inputs() }), /nobody/);
});

// The char_ tools are listed from project facts (char-tools-gate.mjs): the snapshot project has a
// character, a studio extension and a (fake) Sketchfab key in its own env file, so the listing holds every char_ tool.
function charProject() {
  const root = makeProject();
  const fox = join(root, "art", "characters", "fox");
  nodeFs.mkdirSync(fox, { recursive: true });
  nodeFs.writeFileSync(join(fox, "character.json"), "{}");
  nodeFs.writeFileSync(
    join(root, [".", "env"].join("")),
    "SKETCHFAB_API_KEY=fake-token-for-test\n",
  );
  const extension = join(root, ".playdreams", "studio-extensions", "local-coat");
  nodeFs.mkdirSync(extension, { recursive: true });
  nodeFs.writeFileSync(join(extension, "extension.json"), "{}");
  return root;
}

async function liveLocalTools() {
  const pipes = rpcPipes();
  const srv = await startServer({
    root: charProject(),
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    studio: { spawnWorker: inProcessWorkerFactory({ storeDeps: ignoredStoreDeps }) },
  });
  try {
    await pipes.init();
    const { tools } = (await pipes.call("tools/list", {})).result;
    return tools
      .filter((t) => LOCAL_GROUPS.includes(t.name.split("_")[0]))
      .map((t) => ({ name: t.name, readOnlyHint: t.annotations?.readOnlyHint === true }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  } finally {
    pipes.input.end();
    await srv.done;
  }
}

test("local-tools.json equals the live server's local listing (UPDATE_GOLDEN=1 refreshes)", async () => {
  const live = await liveLocalTools();
  const p = join(HARNESS_ROOT, LOCAL_TOOLS_REL);
  if (process.env.UPDATE_GOLDEN === "1") {
    const note =
      "Snapshot of the local playdreams MCP tools (pd, chat, studio, art, char, civcharts) for persona tool expansion (lib/persona-tools.mjs). Regenerate: UPDATE_GOLDEN=1 node --test .playdreams/scripts/lib/persona-tools.test.mjs";
    nodeFs.writeFileSync(p, `${JSON.stringify({ note, tools: live }, null, 2)}\n`);
  }
  const snap = JSON.parse(nodeFs.readFileSync(p, "utf8"));
  assert.deepEqual(snap.tools, live, "stale snapshot: UPDATE_GOLDEN=1 regenerates it");
});

test("Jen is granted every char_ tool when the project facts are on; her web and art variants none", () => {
  const off = inputs();
  assert.deepEqual(off.facts, { characters: false }, "the harness root holds no character");
  const plain = resolveTools({ id: "jen", inputs: { ...off, facts: { characters: true } } });
  assert.equal(plain.length, COUNTS.jen + 18, "char_extensions waits for a studio extension");
  assert.ok(!plain.includes("mcp__playdreams__char_extensions"));
  const web = resolveTools({
    id: "jen",
    inputs: { ...off, facts: { characters: true, extensions: true } },
  });
  assert.equal(web.length, COUNTS.jen + 19, "char_extension_preview needs an engine that draws");
  const i = { ...off, facts: { characters: true, extensions: true, pictures: true } };
  const char = i.local.map((t) => t.name).filter((n) => n.startsWith("char_"));
  assert.equal(char.length, 20, "the snapshot is taken with the project facts on");
  const jen = resolveTools({ id: "jen", inputs: i });
  for (const n of char) assert.ok(jen.includes(`mcp__playdreams__${n}`), n);
  assert.equal(jen.length, COUNTS.jen + 20);
  // Facts off: the default list (and the context budget) is unchanged.
  assert.deepEqual(
    resolveTools({ id: "jen", inputs: off }).filter((t) => t.includes("__char_")),
    [],
  );
  for (const variant of ["web", "art"])
    assert.deepEqual(
      resolveTools({ id: "jen", variant, inputs: i }).filter((t) => t.includes("__char_")),
      [],
      variant,
    );
  for (const id of ["civi", "dani"])
    assert.ok(!resolveTools({ id, inputs: i }).some((t) => t.includes("__char_")), id);
});

test("readToolInputs reads the characters fact from the root (a folder with character.json)", () => {
  const files = new Map([
    [join("R", "art", "characters"), [{ name: "fox", isDirectory: () => true }]],
    [join("R", "art", "characters", "fox", "character.json"), "{}"],
  ]);
  const fsLike = {
    readFileSync: (p, enc) => nodeFs.readFileSync(join(HARNESS_ROOT, nodeFsRel(p)), enc),
    readdirSync: (p) => files.get(p) ?? [],
    existsSync: (p) => files.has(p),
  };
  assert.deepEqual(readToolInputs({ fsLike, root: "R" }).facts, { characters: true });
});

const nodeFsRel = (p) => String(p).replace(/^R[\\/]/, "");

test("the persona characters fact agrees with the server's char-tools-gate rule", async () => {
  const { hasCharacters } = await import("../playdreams-mcp/char-tools-gate.mjs");
  const root = makeProject();
  const fox = join(root, "art", "characters", "fox");
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, enc) =>
      nodeFs.readFileSync(join(HARNESS_ROOT, String(p).slice(String(root).length + 1)), enc),
  };
  const steps = [
    () => {},
    () => nodeFs.mkdirSync(fox, { recursive: true }),
    () => nodeFs.writeFileSync(join(fox, "character.json"), "{}"),
  ];
  for (const step of steps) {
    step();
    assert.equal(readToolInputs({ fsLike, root }).facts.characters, hasCharacters(root));
  }
  assert.equal(hasCharacters(root), true);
});
