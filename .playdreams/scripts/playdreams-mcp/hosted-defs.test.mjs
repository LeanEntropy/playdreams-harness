// @policy-test
// The bundled hosted definitions (sign-in plan §9): every gdk, assets and templates tool of the
// pinned catalogue, with a description and an input schema; the build script's checks; and the
// manifest ships the C2-C4 files an install needs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildDefs,
  pinnedDiff,
  runCli,
  vettedGaps,
  withContractText,
} from "../hosted-defs-build.mjs";
import { PD_ASSETS_ORIGIN } from "../lib/pd-origins.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { EXIT } from "../verdict.mjs";
import { writeToolsCache } from "./hosted-cache.mjs";
import { BUNDLED_DEFS_PATH, bundledFor, bundledHosted, groupDefs } from "./hosted-defs.mjs";
import { HOSTED_GROUPS, pinnedHosted } from "./hosted-support.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const hosted = (name) => HOSTED_GROUPS.some((g) => name.startsWith(`${g}_`));

test("hosted-bundled-defs.json holds exactly the pinned catalogue's hosted tools, in full", () => {
  const bundled = bundledHosted();
  const want = pinnedHosted()
    .map((t) => t.name)
    .filter(hosted);
  assert.ok(want.length >= 15);
  assert.deepEqual(bundled.map((t) => t.name).sort(), [...want].sort());
  for (const t of bundled) {
    assert.equal(typeof t.description, "string", t.name);
    assert.ok(t.description.length > 0, t.name);
    assert.equal(t.inputSchema?.type, "object", t.name);
  }
  assert.deepEqual(pinnedDiff(JSON.parse(readFileSync(BUNDLED_DEFS_PATH, "utf8"))), {
    missing: [],
    extra: [],
  });
});

test("buildDefs orders by the pinned catalogue and pinnedDiff names the gaps", () => {
  const pinned = [{ name: "gdk_b" }, { name: "gdk_a" }, { name: "assets_x" }];
  const body = buildDefs(
    {
      gdk: [
        { name: "a", description: "A", inputSchema: { type: "object" } },
        { name: "b", title: "B", description: "B" },
      ],
      assets: [{ name: "y", description: "Y", annotations: { readOnlyHint: true } }],
    },
    pinned,
  );
  assert.deepEqual(
    body.tools.map((t) => t.name),
    ["gdk_b", "gdk_a", "assets_y"],
  );
  assert.equal(body.tools[0].title, "B");
  assert.deepEqual(body.tools[0].inputSchema, { type: "object", properties: {} });
  assert.deepEqual(pinnedDiff(body, pinned), { missing: ["assets_x"], extra: ["assets_y"] });
});

test("a cold canonical group lists the bundled defs; a custom upstream lists only its fallbacks", () => {
  const bundled = bundledHosted();
  const call = () => null;
  const st = (url) => ({ u: { group: "assets", url }, tools: [] });
  const canonical = groupDefs(st(PD_ASSETS_ORIGIN), {
    fallbacks: {},
    bundled,
    call,
  });
  assert.deepEqual(
    canonical.map((d) => d.name).sort(),
    bundledFor("assets", bundled)
      .map((t) => `assets_${t.name}`)
      .sort(),
  );
  assert.deepEqual(groupDefs(st("https://assets.example"), { fallbacks: {}, bundled, call }), []);
});

test("the manifest ships the pd-key libs and the C4 hosted files", () => {
  const manifest = readFileSync(join(HERE, "..", "..", "template-manifest.json"), "utf8");
  for (const f of [
    "lib/pd-key-trial.mjs",
    "lib/pd-key-connect.mjs",
    "lib/pd-key-loopback.mjs",
    "lib/pd-key-gh.mjs",
    "lib/pd-key-signin.mjs",
    "playdreams-mcp/hosted-access.mjs",
    "playdreams-mcp/hosted-defs.mjs",
    "playdreams-mcp/hosted-bundled-defs.json",
    "hosted-defs-build.mjs",
  ])
    assert.ok(manifest.includes(`".playdreams/scripts/${f}"`), f);
});

test("bundled gdk descriptions are the shipped contract's vetted text", () => {
  const contractPath = join(HERE, "..", "..", "mcp-contracts", "pd-gdk.tools.json");
  const contract = JSON.parse(readFileSync(contractPath, "utf8"));
  const bundled = new Map(bundledHosted().map((t) => [t.name, t.description]));
  for (const t of contract.tools) assert.equal(bundled.get(`gdk_${t.name}`), t.description, t.name);
  const live = [
    { name: "get_taxonomy", description: "names a vendor" },
    { name: "x", description: "kept" },
  ];
  assert.deepEqual(
    withContractText(live, contract).map((t) => t.description),
    [contract.tools.find((t) => t.name === "get_taxonomy").description, "kept"],
  );
});

test("generation stops before writing when the contract is unreadable or lacks a vetted text", async () => {
  const real = readFileSync(join(HERE, "..", "..", "mcp-contracts", "pd-gdk.tools.json"), "utf8");
  const root = makeTempDir("hosted-defs-");
  for (const group of HOSTED_GROUPS) {
    const tools = bundledFor(group, bundledHosted()).map((t) => ({ ...t, description: "live" }));
    writeToolsCache(root, group, { fetchedAt: 1, tools });
  }
  const out = join(root, "out.json");
  const errs = [];
  const cli = () =>
    runCli({
      argv: ["--from-cache"],
      root,
      out,
      stdout: { write() {} },
      stderr: { write: (t) => errs.push(t) },
    });
  assert.equal(await cli(), EXIT.fail, "no contract");
  assert.equal(existsSync(out), false);
  assert.match(errs.at(-1), /pd-gdk\.tools\.json is missing or unreadable/);

  const dir = join(root, ".playdreams", "mcp-contracts");
  mkdirSync(dir, { recursive: true });
  const contract = JSON.parse(real);
  contract.tools = contract.tools.map((t) =>
    t.name === "get_taxonomy" ? { ...t, description: " " } : t,
  );
  writeFileSync(join(dir, "pd-gdk.tools.json"), JSON.stringify(contract));
  assert.equal(await cli(), EXIT.fail, "a blank vetted text");
  assert.equal(existsSync(out), false);
  assert.match(errs.at(-1), /no vetted description in pd-gdk\.tools\.json for: get_taxonomy/);

  writeFileSync(join(dir, "pd-gdk.tools.json"), real);
  assert.equal(await cli(), EXIT.pass);
  const gdk = JSON.parse(readFileSync(out, "utf8")).tools.filter((t) => t.name.startsWith("gdk_"));
  assert.ok(gdk.length > 0 && gdk.every((t) => t.description !== "live"), "vetted text only");
  assert.equal(vettedGaps({ tools: [{ name: "gdk_x" }] }, null), null);
  assert.deepEqual(
    vettedGaps({ tools: [{ name: "gdk_x" }, { name: "assets_y" }] }, { tools: [] }),
    ["x"],
  );
});
