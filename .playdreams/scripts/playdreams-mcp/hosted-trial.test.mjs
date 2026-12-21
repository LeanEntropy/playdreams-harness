// C4 through the forwarded tool entry point (fwd.call): a cold install (empty home and project
// cache) lists the bundled definitions and its first asset or template call mints the trial and
// forwards; trial counters, the 2-day warning, trial-ended and the once-per-session offer.
// Fake upstreams and a fake pd-auth transport only: no network, no real key file.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readKeyFile } from "../lib/pd-key-file.mjs";
import { AGENT_SENTENCES } from "../lib/pd-key-reasons.mjs";
import { ensureTrial } from "../lib/pd-key-trial.mjs";
import {
  PD_ASSETS_ORIGIN,
  PD_AUTH_ORIGIN,
  PD_GDK_ORIGIN,
  PD_TEMPLATES_ORIGIN,
} from "../lib/pd-origins.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { gdkFallbacks } from "./gdk-fallback.mjs";
import { MARKER_REL } from "./hosted-access.mjs";
import { hostedRoot } from "./hosted-cache.mjs";
import { createHostedForwarder, pdKeyGetter } from "./hosted-forward.mjs";
import { FAKE_KEY, fakeUpstream, routeUpstreams, tool } from "./hosted-testkit.mjs";

const AUTH = PD_AUTH_ORIGIN;
const ORIGINS = {
  gdk: PD_GDK_ORIGIN,
  assets: PD_ASSETS_ORIGIN,
  templates: PD_TEMPLATES_ORIGIN,
};
const SERVERS = {
  gdk: "pd-game-design-knowledge",
  assets: "pd-asset-bank",
  templates: "pd-code-templates",
};
const noRun = () => ({ status: 0 });
const text = (r) => r.content.map((c) => c.text).join("\n");

async function boot({
  key = null,
  upstream = {},
  sessionId = "s-1",
  root = makeTempDir("pd-c4-"),
} = {}) {
  const ups = {};
  for (const g of Object.keys(ORIGINS))
    ups[g] = await fakeUpstream({
      origin: ORIGINS[g],
      tools: [tool("search_assets"), tool("list_templates"), tool("get_taxonomy")],
      ...upstream,
    });
  const home = makeTempDir("pd-c4-home-");
  const keyFile = join(home, ".playdreams", "auth", "pd-key.json");
  const env = { PLAYDREAMS_AUTH_URL: AUTH };
  const mints = [];
  const authFetch = async (url, init) => {
    mints.push({ url, auth: init.headers.authorization });
    return Response.json({ expires_at: "2026-12-13T00:00:00.000Z" });
  };
  const changes = [];
  const fwd = createHostedForwarder({
    root,
    upstreams: Object.keys(ORIGINS).map((g) => ({
      group: g,
      server: SERVERS[g],
      url: ups[g].pdUrl,
    })),
    getKey: key ? () => key : pdKeyGetter(root, { osEnv: env, keyFile }),
    fetchImpl: routeUpstreams(Object.values(ups)),
    fallbacks: gdkFallbacks(),
    mintTrial: () => ensureTrial({ keyFile, env, fetchFn: authFetch, run: noRun, root }),
    sessionId,
    onTools: (g, tools) => changes.push({ g, names: tools.map((t) => t.name) }),
  });
  const close = () => Promise.all(Object.values(ups).map((u) => u.close()));
  return { ups, root, keyFile, mints, changes, fwd, close };
}

test("cold install: bundled defs listed; the first asset and template calls mint the trial and forward", async (t) => {
  const s = await boot();
  t.after(s.close);
  assert.equal(existsSync(hostedRoot(s.root)), false, "empty project cache");
  assert.equal(existsSync(s.keyFile), false, "empty home");
  await Promise.all(["assets", "templates"].map((g) => s.fwd.ensure(g)));
  const listed = Object.fromEntries(s.changes.map((c) => [c.g, c.names]));
  assert.ok(listed.assets.includes("assets_search_assets"), "bundled assets tools listed");
  assert.ok(
    listed.templates.includes("templates_list_templates"),
    "bundled templates tools listed",
  );
  assert.equal(s.ups.assets.requests.length, 0, "no key yet: no upstream request");

  const r = await s.fwd.call("assets_search_assets", { query: "tree" });
  assert.match(text(r), /called search_assets/);
  const file = readKeyFile(s.keyFile);
  assert.equal(file.kind, "trial");
  assert.equal(s.mints.length, 1);
  assert.equal(s.mints[0].url, `${AUTH}/v1/trial`);
  const calls = s.ups.assets.requests.filter((q) => q.method === "tools/call");
  assert.deepEqual(
    calls.map((q) => q.auth),
    [`Bearer ${file.key}`],
  );

  const r2 = await s.fwd.call("templates_list_templates", {});
  assert.match(text(r2), /called list_templates/);
  assert.equal(s.mints.length, 1, "the trial is minted once");
  await s.fwd.idle();
  assert.ok(!JSON.stringify([r, r2, s.fwd.status()]).includes(file.key));
});

test("trial counters are kept; from 2 days left the warning line appears once per session", async (t) => {
  const s = await boot({
    key: FAKE_KEY,
    upstream: { headers: { "pd-trial": "days=5; calls=900" } },
  });
  t.after(s.close);
  const a = await s.fwd.call("assets_search_assets", {});
  assert.doesNotMatch(text(a), /Trial ends/);
  assert.deepEqual({ ...s.fwd.trial(), at: undefined }, { days: 5, calls: 900, at: undefined });
  for (const u of Object.values(s.ups)) u.set({ headers: { "pd-trial": "days=2; calls=40" } });
  const b = await s.fwd.call("assets_search_assets", {});
  assert.match(
    b.content.at(-1).text,
    /^\[PlayDreams\] Trial ends in 2 days\. Sign in free with Google or GitHub to keep the hosted services: say "sign me in" or open the Keys page\.$/,
  );
  const c = await s.fwd.call("templates_list_templates", {});
  assert.doesNotMatch(text(c), /Trial ends/, "once per session");
  const marker = JSON.parse(readFileSync(join(s.root, MARKER_REL), "utf8"));
  assert.equal(marker.session, "s-1");
  assert.equal(marker.warned, true);
});

test("trial-ended is handled like no key: offline fallback plus the fixed sentence, once per session", async (t) => {
  const s = await boot({ key: FAKE_KEY });
  t.after(s.close);
  const body = { error: "auth", reason: "trial-ended", trial: { days: 0, calls: 0 } };
  for (const u of Object.values(s.ups)) u.set({ status: { "tools/call": 403 }, statusBody: body });
  const r = await s.fwd.call("gdk_get_taxonomy", {});
  assert.equal(JSON.parse(r.content[0].text).fallback, true, "the offline taxonomy answers");
  assert.ok(text(r).includes(AGENT_SENTENCES["trial-ended"]));
  assert.match(text(r), /pd-key\.mjs connect --json/);
  assert.deepEqual({ ...s.fwd.trial(), at: undefined }, { days: 0, calls: 0, at: undefined });
  const r2 = await s.fwd.call("assets_search_assets", {});
  assert.equal(r2.isError, true);
  assert.match(text(r2), /refused this call \(trial-ended\)/);
  assert.ok(!text(r2).includes(AGENT_SENTENCES["trial-ended"]), "asked once per session");
  // Another session (same project) is asked again; the same session in a new process is not.
  const same = await boot({ key: FAKE_KEY, root: s.root, sessionId: "s-1" });
  const next = await boot({ key: FAKE_KEY, root: s.root, sessionId: "s-2" });
  t.after(same.close);
  t.after(next.close);
  for (const b of [same, next])
    for (const u of Object.values(b.ups))
      u.set({ status: { "tools/call": 403 }, statusBody: body });
  assert.ok(!text(await same.fwd.call("gdk_get_taxonomy", {})).includes("Tell the user"));
  assert.ok(
    text(await next.fwd.call("gdk_get_taxonomy", {})).includes(AGENT_SENTENCES["trial-ended"]),
  );
});

test("a refused trial mint falls back with the no-key sentence and does not retry at once", async (t) => {
  const s = await boot();
  t.after(s.close);
  let mints = 0;
  const fwd = createHostedForwarder({
    root: s.root,
    upstreams: [{ group: "gdk", server: SERVERS.gdk, url: s.ups.gdk.pdUrl }],
    fallbacks: gdkFallbacks(),
    mintTrial: async () => {
      mints++;
      return { ok: false, reason: "unreachable" };
    },
    sessionId: "s-mint",
  });
  const r = await fwd.call("gdk_get_taxonomy", {});
  assert.equal(JSON.parse(r.content[0].text).fallback, true);
  assert.ok(text(r).includes(AGENT_SENTENCES["no-key"]));
  await fwd.call("gdk_search_genres", { query: "puzzle" });
  assert.equal(mints, 1);
  assert.equal(s.ups.gdk.requests.length, 0);
});
