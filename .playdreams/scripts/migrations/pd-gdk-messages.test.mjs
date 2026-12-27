// The design-knowledge migration's user-facing lines must name the REAL cause and the command that
// fixes it. (1) A pending mcp-base.json sidecar was reported as "pd-auth unreachable … check
// pd-admin health (owner)", pointing users at an owner-only service. (2) A stock pre-rename
// templates entry (no headersHelper at all) printed a hand-edit "manual" line for something the
// migration can do itself.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { GDK_NEW } from "../lib/mcp-renamed.mjs";
import { fixLine } from "../lib/pd-key-reasons.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import {
  addPdGdkEntries,
  MIGRATIONS_REL,
  pdGdkProbeLines,
  probeAndComplete,
  readMigrations,
} from "./pd-gdk.mjs";
import { composedBase } from "./pd-gdk-probe.mjs";

const MCP_VAR = ["$", "{PLAYDREAMS_MCP_TOKEN}"].join("");
const TPL_VAR = ["$", "{PLAYDREAMS_TEMPLATES_TOKEN}"].join("");
const NEW_HELPER = "node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_MCP_TOKEN";
const http = (url, tokenVar, helper) => ({
  type: "http",
  url,
  headers: { Authorization: `Bearer ${tokenVar}` },
  ...(helper ? { headersHelper: helper } : {}),
});
const NEW_BASE = {
  mcpServers: {
    [GDK_NEW]: http("https://pd-gdk.example/mcp", MCP_VAR, NEW_HELPER),
    "pd-code-templates": http("https://templates.example", MCP_VAR, NEW_HELPER),
  },
};
// The shape every release before the rename shipped: no headersHelper, the old token variable.
const STOCK_OLD_TEMPLATES = http("https://templates.example", TPL_VAR);
const OLD_BASE = { mcpServers: { templates: STOCK_OLD_TEMPLATES } };

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data, null, 2));
};

function project({ base = NEW_BASE, sidecar = null, templates = STOCK_OLD_TEMPLATES } = {}) {
  const root = join(makeTempDir("pdgdk-msg-"), "proj");
  put(root, ".playdreams/config.json", { engine: "godot" });
  put(root, ".playdreams/engines/godot/mcp.json", { mcpServers: {} });
  put(root, ".playdreams/mcp-base.json", base);
  if (sidecar) put(root, ".playdreams/mcp-base.json.harness-new", sidecar);
  put(root, ".mcp.json", { mcpServers: { templates } });
  return root;
}

test("a pending mcp-base sidecar is reported as such — never as pd-auth unreachable", async () => {
  const root = project({ base: OLD_BASE, sidecar: NEW_BASE });
  const r = await probeAndComplete(root); // default probe: no entry → no network call
  const text = r.lines.join("\n");
  assert.equal(r.state, "pending");
  assert.ok(!text.includes(fixLine("unreachable")), text);
  assert.ok(!/unreachable/.test(text), text);
  assert.ok(text.includes(".playdreams/mcp-base.json.harness-new"), text);
  assert.ok(text.includes("resolve-sidecars.mjs") && text.includes("mcp-build.mjs"), text);
  assert.ok(text.includes("migrations/pd-gdk.mjs"), `says how to re-run:\n${text}`);
  assert.equal(readMigrations(root).gdkRenameProbe.reason, "mcp-fragment-pending");
  const pre = pdGdkProbeLines(root).join("\n");
  assert.ok(!/pd-auth|pd-admin/.test(pre), pre);
  assert.ok(pre.includes("resolve-sidecars.mjs"), pre);
});

test("no shipped design-knowledge upstream names the harness update, not pd-auth", async () => {
  const root = project({ base: OLD_BASE });
  const r = await probeAndComplete(root);
  const text = r.lines.join("\n");
  assert.ok(!/pd-auth|pd-admin|unreachable/.test(text), text);
  assert.ok(text.includes("hosted-upstreams.json") && text.includes("migrations/pd-gdk.mjs"), text);
});

test("a real probe reason still maps to the PD key fix lines", async () => {
  const root = project();
  const r = await probeAndComplete(root, {
    probe: async () => ({ status: "unverifiable", reason: "no key resolved" }),
  });
  assert.ok(r.lines.includes(`Fix: ${fixLine("missing")}`), r.lines.join("\n"));
});

test("still no key: the second run tells the same and writes nothing; a real probe is recorded", async () => {
  const root = project();
  const file = join(root, MIGRATIONS_REL);
  const run = (v) => probeAndComplete(root, { probe: async () => v, refresh: async () => {} });
  const noKey = { status: "unverifiable", reason: "no key: PLAYDREAMS_MCP_TOKEN not found" };
  const first = await run(noKey);
  // An old time, so that a second write cannot go unnoticed within one millisecond.
  const old = { ...readMigrations(root) };
  old.gdkRenameProbe = { ...old.gdkRenameProbe, at: "2026-01-01T00:00:00.000Z" };
  writeFileSync(file, JSON.stringify(old));
  const before = readFileSync(file, "utf8");
  assert.deepEqual(await run(noKey), first, "the same state, reason and fix");
  assert.equal(readFileSync(file, "utf8"), before);

  // The server was asked and refused: each time is a new fact, even under the same reason.
  await run({ status: "unverifiable", reason: "missing" });
  assert.notEqual(readMigrations(root).gdkRenameProbe.at, "2026-01-01T00:00:00.000Z");
  await run({ status: "unverifiable", reason: "unknown" });
  assert.equal(readMigrations(root).gdkRenameProbe.reason, "unknown");
  await run(noKey);
  assert.equal(readMigrations(root).gdkRenameProbe.reason, "missing");
  assert.equal((await run({ status: "pass" })).state, "done", "a key completes it");
});

test("a stock pre-rename templates entry gains the helper — no manual line", () => {
  const root = project();
  const added = addPdGdkEntries(root, { base: composedBase(root) });
  const t = readJson(join(root, ".mcp.json")).mcpServers["pd-code-templates"];
  assert.equal(t.headersHelper, NEW_HELPER);
  assert.equal(t.headers.Authorization, `Bearer ${MCP_VAR}`);
  assert.deepEqual(
    added.manual.filter((l) => l.includes("pd-code-templates")),
    [],
  );
});

test("a customized helper keeps its manual line, and it points at mcp-resolve", () => {
  const root = project({
    templates: http("https://templates.example", TPL_VAR, "my-own-helper --flag"),
  });
  const added = addPdGdkEntries(root, { base: composedBase(root) });
  const line = added.manual.find((l) => l.includes("headersHelper"));
  assert.ok(line, added.manual.join("\n"));
  assert.ok(line.includes("mcp-resolve.mjs"), line);
  assert.equal(
    readJson(join(root, ".mcp.json")).mcpServers["pd-code-templates"].headersHelper,
    "my-own-helper --flag",
  );
});
