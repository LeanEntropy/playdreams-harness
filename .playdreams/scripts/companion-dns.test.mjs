import assert from "node:assert/strict";
import { test } from "node:test";
import { companionHost, ensureDnsRoute, resolveCloudflared } from "./companion-dns.mjs";

const ZONE_ENV = { COMPANION_CLOUDFLARE_BASE_DOMAIN: "games.example" };
const noExists = () => false; // ignore machine-specific well-known paths in tests

test("companionHost builds <sub>-companion.<zone>", () => {
  assert.equal(companionHost("my-game", {}), null, "no default zone");
  assert.equal(
    companionHost("maj", { COMPANION_CLOUDFLARE_BASE_DOMAIN: "example.dev" }),
    "maj-companion.example.dev",
  );
});

test("resolveCloudflared honors the explicit override, else falls back to PATH", () => {
  assert.equal(
    resolveCloudflared({ COMPANION_CLOUDFLARE_CLOUDFLARED: "/opt/cf" }, noExists),
    "/opt/cf",
  );
  assert.equal(resolveCloudflared({}, noExists), "cloudflared");
});

test("ensureDnsRoute: success passes the tunnel + host to cloudflared", () => {
  let call;
  const run = (bin, args) => {
    call = { bin, args };
    return { status: 0, stdout: "Added CNAME maj-companion.games.example" };
  };
  const env = { COMPANION_CLOUDFLARE_BASE_DOMAIN: "games.example" };
  const r = ensureDnsRoute({ subdomain: "maj", env, run, exists: noExists });
  assert.equal(r.ok, true);
  assert.equal(r.host, "maj-companion.games.example");
  assert.equal(call.bin, "cloudflared");
  assert.deepEqual(call.args, [
    "tunnel",
    "route",
    "dns",
    "companion",
    "maj-companion.games.example",
  ]);
});

test("ensureDnsRoute: a pre-existing record counts as success", () => {
  const run = () => ({
    status: 1,
    stderr: "Failed to add route: code: 1003, A CNAME record with that host already exists.",
  });
  const r = ensureDnsRoute({ subdomain: "maj", env: ZONE_ENV, run, exists: noExists });
  assert.equal(r.ok, true);
  assert.match(r.message, /already present/);
});

test("ensureDnsRoute: no zone configured is a non-fatal miss that names the variable", () => {
  const run = () => assert.fail("must not run cloudflared without a zone");
  const r = ensureDnsRoute({ subdomain: "maj", env: {}, run, exists: noExists });
  assert.equal(r.ok, false);
  assert.match(r.message, /COMPANION_CLOUDFLARE_BASE_DOMAIN/);
});

test("ensureDnsRoute: missing cloudflared is a non-fatal miss with guidance", () => {
  const run = () => ({ error: { code: "ENOENT" } });
  const r = ensureDnsRoute({ subdomain: "maj", env: ZONE_ENV, run, exists: noExists });
  assert.equal(r.ok, false);
  assert.match(r.message, /cloudflared not found/);
});

test("ensureDnsRoute: custom tunnel name from env", () => {
  let call;
  const run = (_bin, args) => {
    call = { args };
    return { status: 0, stdout: "ok" };
  };
  ensureDnsRoute({
    subdomain: "maj",
    env: { ...ZONE_ENV, COMPANION_CLOUDFLARE_TUNNEL: "t2" },
    run,
    exists: noExists,
  });
  assert.equal(call.args[3], "t2");
});

test("ensureDnsRoute: other non-zero exit surfaces the last output line, non-fatal", () => {
  const run = () => ({ status: 1, stderr: "boom: bad zone" });
  const r = ensureDnsRoute({ subdomain: "maj", env: ZONE_ENV, run, exists: noExists });
  assert.equal(r.ok, false);
  assert.match(r.message, /boom/);
});
