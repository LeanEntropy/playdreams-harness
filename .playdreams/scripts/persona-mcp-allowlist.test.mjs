// @policy-test
// Persona allowlists for the unified `playdreams` MCP server (plan Task 2.5). A persona's
// `mcp__playdreams__*` entries are computed, not hand-picked: the server's live `tools/list` for the
// local groups, plus the pinned hosted catalogue once Phase 4 lands it. Agent `tools:` frontmatter
// refuses partial globs (Phase 0 C9: "zero tools — unrecognized"), so every entry is an exact name.
// Jen can drive the studio, but the page key that approves paid work lives only in the worker and
// the artist's browser; a session that can drive that browser is outside the approval boundary, so
// Jen carries no browser-control tool (plan, Paid approval).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MAIN_SESSION_ONLY, readToolInputs, resolveTools } from "./lib/persona-tools.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { startServer } from "./playdreams-mcp/server.mjs";
import { inProcessWorkerFactory } from "./playdreams-mcp/studio-app.mjs";
import { ignoredStoreDeps, makeProject, rpcPipes } from "./playdreams-mcp/studio-testkit.mjs";
import { groupOf } from "./playdreams-mcp/tool-registry.mjs";

const PD = "mcp__playdreams__";
const PERSONAS_DIR = join(HARNESS_ROOT, ".playdreams", "personas");
const PERSONAS = readdirSync(PERSONAS_DIR).filter((p) =>
  existsSync(join(PERSONAS_DIR, p, "agent.md")),
);
// Phase 4 hook point: the pinned hosted catalogue, `{ tools: [{ name, annotations? }] }` with
// unified names (`assets_search_assets`, `godot_get_project_index`). Absent until Phase 4.
const CATALOGUE = join(
  HARNESS_ROOT,
  ".playdreams",
  "scripts",
  "playdreams-mcp",
  "pinned-catalogue.json",
);
const HOSTED_GROUPS = ["assets", "godot", "gdk", "templates"];
// The groups Jen owns: studio control, art records and generation, studio chat.
const STUDIO_GROUPS = ["studio", "art", "chat"];
// Groups every persona and variant holds (all read-only).
const SHARED_GROUPS = ["civcharts"];
const BROWSER_CONTROL = [/^mcp__claude-in-chrome__/, /^mcp__Claude_Browser__/, /(^|__)computer$/];

function toolsOf(dir, file = "agent.md") {
  const src = readFileSync(join(dir, file), "utf8");
  const fm = src.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const m = fm?.[1].match(/^tools:\s*(.+)$/m);
  assert.ok(m, `${file} in ${dir} has no \`tools:\` frontmatter line`);
  return m[1]
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}
// A persona's tools are generated from its capability grants (lib/persona-tools.mjs), never typed.
const INPUTS = readToolInputs({ root: HARNESS_ROOT });
const personaTools = (p, variant = null) => resolveTools({ id: p, variant, inputs: INPUTS });
const pdNames = (tools) => tools.filter((t) => t.startsWith(PD)).map((t) => t.slice(PD.length));

function readCatalogue() {
  if (!existsSync(CATALOGUE)) return null;
  const cat = JSON.parse(readFileSync(CATALOGUE, "utf8"));
  assert.ok(Array.isArray(cat?.tools), "pinned-catalogue.json needs a `tools` array");
  return cat.tools;
}

let liveCache = null;
/** Every tool name the real server lists (studio runtime on, in-process worker). */
async function liveToolNames() {
  if (liveCache) return liveCache;
  const pipes = rpcPipes();
  const srv = await startServer({
    root: makeProject(),
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    studio: { spawnWorker: inProcessWorkerFactory({ storeDeps: ignoredStoreDeps }) },
  });
  try {
    await pipes.init();
    const { tools } = (await pipes.call("tools/list", {})).result;
    // Main-session-only tools (studio_jen_*: the orchestrator opens and closes Jen) are never granted.
    liveCache = tools.map((t) => t.name).filter((n) => !MAIN_SESSION_ONLY.test(n));
    return liveCache;
  } finally {
    pipes.input.end();
    await srv.done;
  }
}

const readOnly = (t) => t.annotations?.readOnlyHint === true;

// The hosted groups each persona holds, by mode (the legacy pd-* spellings that once derived these
// were retired in M3.2): Civi every gdk_* plus the read-only godot_*, Dani every gdk_*, Jen every
// assets_* plus the read-only godot_*.
const HOSTED = {
  civi: { gdk: "all", godot: "read-only" },
  dani: { gdk: "all" },
  jen: { assets: "all", godot: "read-only" },
};
function hostedFor(persona, catalogue) {
  const grants = HOSTED[persona] ?? {};
  return (catalogue ?? [])
    .filter((c) => grants[groupOf(c.name)] === "all" || (grants[groupOf(c.name)] && readOnly(c)))
    .map((c) => c.name);
}

/**
 * The expected `mcp__playdreams__` names per persona (without the prefix), sorted: the hosted names
 * above, and for Jen also pd_status (channel state tells her whether artist text is pushed or must
 * be pulled with chat_read; read-only, no secret) and every studio/art/chat tool. Every persona also
 * holds the read-only civcharts tools (optional market data, a shared grant).
 */
function expectedFor(persona, live, catalogue) {
  const own =
    persona === "jen"
      ? live.filter((n) => n === "pd_status" || STUDIO_GROUPS.includes(groupOf(n)))
      : [];
  const shared = live.filter((n) => SHARED_GROUPS.includes(groupOf(n)));
  return [...new Set([...own, ...shared, ...hostedFor(persona, catalogue)])].sort();
}

test("the live server lists studio, art and chat tools to compute from", async () => {
  const live = await liveToolNames();
  for (const g of STUDIO_GROUPS)
    assert.ok(
      live.some((n) => groupOf(n) === g),
      `no ${g}_* tool listed: ${live.join(",")}`,
    );
  assert.ok(live.includes("pd_status"), "pd_status is not listed");
});

for (const persona of PERSONAS) {
  test(`${persona}: every ${PD} entry is an exact name, never a glob`, () => {
    const globbed = personaTools(persona).filter((t) => t.startsWith(PD) && t.includes("*"));
    assert.deepEqual(globbed, [], `${persona} wildcards ${PD} (frontmatter refuses partial globs)`);
  });

  test(`${persona}: every ${PD} entry names a tool that exists`, async () => {
    const known = new Set([
      ...(await liveToolNames()),
      ...(readCatalogue() ?? []).map((t) => t.name),
    ]);
    const unknown = pdNames(personaTools(persona)).filter((n) => !known.has(n));
    assert.deepEqual(unknown, [], `${persona} lists ${PD} tools the server does not have`);
  });

  test(`${persona}: the ${PD} entries equal the computed set`, async () => {
    const got = [...new Set(pdNames(personaTools(persona)))].sort();
    assert.deepEqual(got, expectedFor(persona, await liveToolNames(), readCatalogue()));
  });

  test(`${persona}: the generated agent carries the same tools line`, () => {
    const gen = join(HARNESS_ROOT, ".claude", "agents");
    if (!existsSync(join(gen, `${persona}.md`))) return;
    const marker = `GENERATED from .playdreams/personas/${persona}/agent.md `;
    if (!readFileSync(join(gen, `${persona}.md`), "utf8").includes(marker)) return; // a variant
    assert.deepEqual(
      toolsOf(gen, `${persona}.md`),
      personaTools(persona),
      "run projection-build.mjs",
    );
  });
}

test("Jen holds every studio, art and chat tool", async () => {
  const jen = new Set(pdNames(personaTools("jen")));
  const missing = (await liveToolNames()).filter(
    (n) => STUDIO_GROUPS.includes(groupOf(n)) && !jen.has(n),
  );
  assert.deepEqual(missing, [], "studio/art/chat tools Jen lacks");
});

test("Jen holds no browser-control tool and no glob that could grant one", () => {
  const tools = personaTools("jen");
  const browser = tools.filter((t) => BROWSER_CONTROL.some((re) => re.test(t)));
  assert.deepEqual(browser, [], "browser-control tools in Jen's allowlist");
  const broad = tools.filter((t) => t === "*" || /^mcp__\*?$|^mcp__\*/.test(t));
  assert.deepEqual(broad, [], "a server-wide MCP glob would grant browser control");
});

test("Jen holds no Godot write tool", () => {
  const cat = readCatalogue();
  const godot = pdNames(personaTools("jen")).filter((n) => groupOf(n) === "godot");
  if (!cat) {
    assert.deepEqual(godot, [], "godot_* names before the pinned catalogue exists");
    return;
  }
  const byName = new Map(cat.map((t) => [t.name, t]));
  const writes = godot.filter((n) => !readOnly(byName.get(n) ?? {}));
  assert.deepEqual(writes, [], "Godot tools without readOnlyHint in Jen's allowlist");
});

test("Civi and Dani hold no studio, art or chat tool (Jen owns the studio)", () => {
  for (const p of ["civi", "dani"].filter((x) => PERSONAS.includes(x))) {
    const held = pdNames(personaTools(p)).filter((n) => STUDIO_GROUPS.includes(groupOf(n)));
    assert.deepEqual(held, [], `${p} holds studio tools`);
  }
});

// Civi reads Jen's frames to align a spec; every Figma write (and Framelink's image download, which
// writes into the project) stays with Jen. The generated agent file is checked as well as the grant.
const FIGMA_READ = ["mcp__framelink-figma__get_figma_data"];
test("Civi's Figma grant is read-only: get_figma_data only, no glob, no write tool", () => {
  const generated = join(HARNESS_ROOT, ".claude", "agents", "civi.md");
  const lists = [personaTools("civi")];
  if (existsSync(generated))
    lists.push(toolsOf(join(HARNESS_ROOT, ".claude", "agents"), "civi.md"));
  for (const tools of lists) {
    const figma = tools.filter((t) => /figma/i.test(t));
    assert.deepEqual(figma, FIGMA_READ, "Civi's Figma tools");
  }
});

test("hosted groups wait for the pinned catalogue (Phase 4 hook point)", () => {
  if (readCatalogue()) return; // the per-persona equality test above then covers them
  const hosted = new RegExp(`^${PD}(${HOSTED_GROUPS.join("|")})_`);
  const early = PERSONAS.flatMap((p) => personaTools(p).filter((t) => hosted.test(t)));
  assert.deepEqual(early, [], `hosted names listed before ${CATALOGUE} exists`);
});

// The art-profile Jen (.playdreams/profiles/art/personas/jen/agent.md): exactly every tool of the
// art install's groups (pd, chat, studio, art, assets, civcharts), exact names, no godot_*, no
// browser control.
const ART_GROUPS = ["pd", "chat", "studio", "art", "assets", "civcharts"];

test("art Jen: exactly the pd/chat/studio/art/assets/civcharts names, exact, no godot_*, no browser control", async () => {
  const tools = personaTools("jen", "art");
  assert.deepEqual(
    tools.filter((t) => t.includes("*")),
    [],
    "no globs",
  );
  assert.deepEqual(
    tools.filter((t) => BROWSER_CONTROL.some((re) => re.test(t))),
    [],
  );
  assert.deepEqual(
    tools.filter((t) => t.startsWith("mcp__") && !t.startsWith(PD)),
    [],
    "only playdreams MCP tools",
  );
  const live = (await liveToolNames()).filter((n) => ART_GROUPS.includes(groupOf(n)));
  const hosted = (readCatalogue() ?? []).map((t) => t.name).filter((n) => groupOf(n) === "assets");
  assert.deepEqual([...new Set(pdNames(tools))].sort(), [...new Set([...live, ...hosted])].sort());
});
