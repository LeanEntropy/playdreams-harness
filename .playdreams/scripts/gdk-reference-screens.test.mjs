// gdk-reference-screens: parses the Reference screens section of saved gdk_get_genre_details output
// (URLs already rewritten by the server) and fetches through gdk-screen's origin-pinned runCli with
// an injected fetchFn, so no test touches the network. The key is synthetic.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main, parseReferenceScreens } from "./gdk-reference-screens.mjs";
import { PD_GDK_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const UPSTREAMS = join("scripts", "playdreams-mcp", "hosted-upstreams.json");
const SHIPPED = readFileSync(join(HERE, "..", UPSTREAMS), "utf8");
const ORIGIN = PD_GDK_ORIGIN;
const KEY = `pdk_${"A".repeat(43)}`; // synthetic, never a real key
const url = (rel) => `${ORIGIN}/screens/v/1.4.0/${rel}`;
// The override must end in pd-key.json, or the resolver falls back to the user's real key file.
const keyFile = (root) => join(root, "home", "auth", "pd-key.json");

const ENTRY = [
  "# Tower Defense",
  "",
  "## Reference screens",
  "",
  "> Reference only: store screenshots of shipped commercial games.",
  "",
  "**1. *Bloons TD 6* (Ninja Kiwi)** · gameplay",
  "",
  `![Bloons TD 6 (Ninja Kiwi), gameplay](${url("casual/arcade/tower-defense-1.webp")})`,
  "",
  "- Landscape: the path map fills the left; a tower shop panel on the right.",
  "- Lives and cash top-left.",
  "",
  "**2. unidentified match-3 game (cats)** · store art · variant: Swap match-3",
  "",
  `![cats](${url("casual/puzzle/match-3-2.webp")})`,
  "",
  "- One board, boosters below.",
  "",
  "## Sources",
  "",
  "- not a screen bullet",
].join("\n");

function project() {
  const root = makeTempDir("gdk-ref-");
  mkdirSync(join(root, ".playdreams", "scripts", "playdreams-mcp"), { recursive: true });
  writeFileSync(join(root, ".playdreams", UPSTREAMS), SHIPPED);
  const md = join(root, "genre.md");
  writeFileSync(md, ENTRY);
  return { root, md };
}

test("the Reference screens section parses into ids, kinds, variants and bullets", () => {
  const s = parseReferenceScreens(ENTRY);
  assert.deepEqual(
    s.map((x) => [x.id, x.title, x.kind, x.variant, x.bullets.length]),
    [
      ["gdk:casual/arcade/tower-defense#1", "Bloons TD 6 (Ninja Kiwi)", "gameplay", null, 2],
      [
        "gdk:casual/puzzle/match-3#2",
        "unidentified match-3 game (cats)",
        "store art",
        "Swap match-3",
        1,
      ],
    ],
  );
  assert.equal(s[1].url, url("casual/puzzle/match-3-2.webp"));
  assert.ok(s.every((x) => x.path === null && x.tags === null));
});

test("an entry without reference screens is unverifiable (exit 2), never an empty pass", async () => {
  const { root } = project();
  const md = join(root, "none.md");
  writeFileSync(md, "# Bingo\n\n## Sources\n");
  const lines = [];
  assert.equal(await main([md], { log: (l) => lines.push(l) }), 2);
  assert.match(lines.join("\n"), /no reference screens/);
});

test("an absent input file exits 3", async () => {
  assert.equal(await main([join(makeTempDir("gdk-ref-"), "missing.md")], { log: () => {} }), 3);
});

test("--fetch caches every screen through gdk-screen and reports its absolute path", async () => {
  const { root, md } = project();
  const calls = [];
  const fetchFn = async (u) => {
    calls.push(u);
    return { status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  };
  const lines = [];
  const env = { PLAYDREAMS_MCP_TOKEN: KEY, PLAYDREAMS_MCP_TOKEN_FILE: keyFile(root) };
  const code = await main([md, "--fetch", "--root", root, "--json"], {
    log: (l) => lines.push(l),
    fetchFn,
    env,
  });
  assert.equal(code, 0);
  const out = JSON.parse(lines.join("\n"));
  assert.equal(calls.length, 2);
  for (const s of out.screens) {
    assert.ok(s.path?.includes(join(".playdreams", ".cache", "pd-gdk", "screens")), s.path);
    assert.ok(existsSync(s.path));
  }
  assert.equal(out.flows, "absent");
});

test("--fetch without a PD key is unverifiable (exit 2) and fetches nothing", async () => {
  const { root, md } = project();
  const calls = [];
  const fetchFn = async (u) => {
    calls.push(u);
    return { status: 200, arrayBuffer: async () => new ArrayBuffer(1) };
  };
  const env = { PLAYDREAMS_MCP_TOKEN_FILE: keyFile(root) };
  assert.equal(await main([md, "--fetch", "--root", root], { log: () => {}, fetchFn, env }), 2);
  assert.equal(calls.length, 0);
});

const flowsAnswer = (tagUrl) => ({
  genre_id: "casual/arcade/tower-defense",
  schema_version: 1,
  content_version: "2026.12.20-1+abcd1234",
  flows: [
    {
      id: "defend",
      kind: "core-loop",
      name: "Defend",
      screens: [
        {
          id: "battle",
          screen_type: "gameplay",
          presentation: "page",
          states: [{ id: "default", shows: "the path" }],
          entry: [{ from: "external:app-launch", trigger: "play" }],
          exit: [{ to: "back", trigger: "pause" }],
          patterns: ["tower-shop"],
          monetization_hook: { type: "none" },
          pattern_not_pixels: "Keep the side shop.",
        },
      ],
    },
  ],
  reference_screens: [{ url: tagUrl, screen_type: "gameplay", flow: "core-loop" }],
});

test("a saved list_reference_screens answer is read tagged; flows tag genre-details screens by URL", async () => {
  const { root, md } = project();
  const listed = join(root, "listed.json");
  writeFileSync(
    listed,
    JSON.stringify({
      notice: "…",
      total: 1,
      results: [
        {
          url: url("casual/puzzle/match-3-2.webp"),
          path: "casual/puzzle/match-3-2.webp",
          genre_id: "casual/puzzle/match-3",
          game: "Cats",
          developer: "Studio",
          kind: "gameplay",
          variant: null,
          screen_type: "gameplay",
          flow: "core-loop",
          elements: ["booster-tray"],
        },
      ],
    }),
  );
  let lines = [];
  assert.equal(await main([listed, "--json"], { log: (l) => lines.push(l) }), 0);
  let out = JSON.parse(lines.join("\n"));
  assert.deepEqual(
    out.screens.map((s) => [s.id, s.title, s.tags.elements]),
    [["gdk:casual/puzzle/match-3#2", "Cats (Studio)", ["booster-tray"]]],
  );
  const flows = join(root, "flows.json");
  writeFileSync(flows, JSON.stringify(flowsAnswer(url("casual/arcade/tower-defense-1.webp"))));
  lines = [];
  assert.equal(await main([md, "--flows", flows, "--json"], { log: (l) => lines.push(l) }), 0);
  out = JSON.parse(lines.join("\n"));
  assert.equal(out.flows, "ok");
  assert.deepEqual(out.screens[0].tags, {
    screen_type: "gameplay",
    flow: "core-loop",
    elements: [],
  });
  assert.equal(out.screens[1].tags, null);
});

test("--seed prints a pattern-spec seed from a flow screen; absent flows are unverifiable", async () => {
  const { root } = project();
  const flows = join(root, "flows.json");
  writeFileSync(flows, JSON.stringify(flowsAnswer(url("x-1.webp"))));
  const lines = [];
  assert.equal(
    await main(["--flows", flows, "--seed", "battle"], { log: (l) => lines.push(l) }),
    0,
  );
  const seed = JSON.parse(lines.join("\n"));
  assert.equal(seed.screen, "battle");
  assert.deepEqual(seed.patterns, ["tower-shop"]);
  const notYet = join(root, "not-yet.json");
  writeFileSync(
    notYet,
    JSON.stringify({
      isError: true,
      content: [{ type: "text", text: '{"code":"screen_flows_not_authored","error":"…"}' }],
    }),
  );
  const why = [];
  assert.equal(await main(["--flows", notYet, "--seed", "battle"], { log: (l) => why.push(l) }), 2);
  assert.match(why.join("\n"), /screen_flows_not_authored/);
  assert.equal(
    await main(["--flows", join(root, "none.json"), "--seed", "battle"], { log: () => {} }),
    3,
  );
});
