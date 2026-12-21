// The Keys page must ALWAYS open: no PD key, no prior setup, and a project whose .gitignore
// predates the Art Studio store rule (the field bug: the store refused, the worker failed, the
// server sat in standalone mode and studio_open was a dead end). The studio CLI path (what
// studio_open falls back to) opens the Keys page here and the Keys routes answer.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openStudio } from "../studio.mjs";
import { httpRequest, makeProject } from "./studio-testkit.mjs";

const saved = {};
const NO_KEY = { PLAYDREAMS_MCP_TOKEN: undefined, PLAYDREAMS_MCP_TOKEN_FILE: "" };
before(() => {
  for (const [k, v] of Object.entries(NO_KEY)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("no key, old .gitignore: the studio heals the store rule and opens on the Keys page", async () => {
  const root = makeProject({ git: true });
  // The harness block as shipped before the store rule (no **/.playdreams/var/jen/sprite-studio/).
  writeFileSync(join(root, ".gitignore"), "# PlayDreams harness\n**/.playdreams/var/state/\n");
  process.env.PLAYDREAMS_MCP_TOKEN_FILE = join(root, ".playdreams", "no-such", "pd-key.json");
  const urls = [];
  const s = await openStudio({
    root,
    section: "keys",
    cwd: root,
    opener: (u) => urls.push(u),
    log: () => {},
  });
  try {
    assert.equal(s.role, "host");
    assert.match(
      readFileSync(join(root, ".gitignore"), "utf8"),
      /^\*\*\/\.playdreams\/var\/jen\/sprite-studio\/$/m,
    );
    const u = new URL(urls[0]);
    assert.equal(u.pathname, "/art-studio/keys");
    assert.equal(u.hash, "", "the Keys page itself, no anchor");
    const origin = `http://127.0.0.1:${s.port}`;
    const page = await httpRequest(s.port, { path: `${u.pathname}${u.search}` });
    assert.equal(page.status, 200);
    const boot = await httpRequest(s.port, {
      method: "POST",
      path: "/api/bootstrap",
      headers: { origin, "content-type": "application/json" },
      body: { code: u.searchParams.get("code") },
    });
    assert.equal(boot.status, 200);
    const keys = await httpRequest(s.port, {
      path: "/api/settings/env",
      headers: { origin, "x-sprite-studio-token": boot.json.linkToken },
    });
    assert.equal(keys.status, 200, "the Keys list answers with no PD key");
    assert.ok(Array.isArray(keys.json.keys));
    assert.ok(
      keys.json.keys.some((k) => k.key === "PLAYDREAMS_MCP_TOKEN"),
      "the PD key can be pasted",
    );
    // The optional sign-in route is mounted and owner-only: no page key, no step.
    const signin = await httpRequest(s.port, {
      method: "POST",
      path: "/api/settings/pd-signin",
      headers: {
        origin,
        "x-sprite-studio-token": boot.json.linkToken,
        "content-type": "application/json",
      },
      body: {},
    });
    assert.equal(signin.status, 403);
    assert.equal(signin.json.code, "BAD_PAGE_KEY");
  } finally {
    await s.close();
  }
});
