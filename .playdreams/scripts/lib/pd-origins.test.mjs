import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  assertPdOrigin,
  isPdOrigin,
  PD_ASSETS_ORIGIN,
  PD_AUTH_ORIGIN,
  PD_GDK_ORIGIN,
  PD_ORIGINS,
  PD_TELEMETRY_ORIGIN,
  PD_TEMPLATES_ORIGIN,
  PD_USERS_HOST,
  PD_USERS_ORIGIN,
  pdOriginOf,
} from "./pd-origins.mjs";

const host = (o) => new URL(o).host;
// The destination pin, by hash so the hostnames live in pd-origins.mjs alone: changing any origin
// fails here until this value is updated on purpose.
const PIN = "d12c9d404e85e162075241e34fa149b91bd828d83faf8349d1ff06749ca92c94";

test("the canonical list is the six named PlayDreams origins, frozen and pinned", () => {
  const named = [
    PD_AUTH_ORIGIN,
    PD_USERS_ORIGIN,
    PD_GDK_ORIGIN,
    PD_ASSETS_ORIGIN,
    PD_TEMPLATES_ORIGIN,
    PD_TELEMETRY_ORIGIN,
  ];
  assert.deepEqual([...PD_ORIGINS].sort(), [...named].sort());
  assert.equal(new Set(PD_ORIGINS).size, 6);
  for (const o of PD_ORIGINS) assert.equal(new URL(o).origin, o, `${o} is a bare https origin`);
  for (const o of PD_ORIGINS) assert.ok(o.startsWith("https://"), o);
  assert.equal(PD_USERS_HOST, host(PD_USERS_ORIGIN));
  const digest = createHash("sha256")
    .update([...PD_ORIGINS].sort().join("\n"))
    .digest("hex");
  assert.equal(digest, PIN);
  assert.ok(Object.isFrozen(PD_ORIGINS));
});

test("canonical URLs pass, with any path, query, case or the default port", () => {
  for (const u of [
    `${PD_AUTH_ORIGIN}/v1/whoami`,
    PD_USERS_ORIGIN,
    `https://${host(PD_GDK_ORIGIN).toUpperCase()}/mcp?x=1`,
    `${PD_TEMPLATES_ORIGIN}:443/`,
    `${PD_TELEMETRY_ORIGIN}/ingest`,
    new URL(`${PD_ASSETS_ORIGIN}/mcp`),
  ]) {
    assert.ok(isPdOrigin(u), String(u));
    assert.equal(assertPdOrigin(u), pdOriginOf(u));
  }
});

test("anything else is refused: other hosts, http, ports, userinfo, look-alikes, junk", () => {
  const authHost = host(PD_AUTH_ORIGIN);
  const sibling = authHost.slice(authHost.indexOf(".") + 1);
  for (const u of [
    `http://${authHost}/v1/whoami`,
    `${PD_AUTH_ORIGIN}:8443/`,
    `https://evil.example/${PD_AUTH_ORIGIN}`,
    `${PD_AUTH_ORIGIN}.evil.example/`,
    `${PD_USERS_ORIGIN}./`,
    `https://x@${PD_USERS_HOST}/`,
    `https://x:y@${PD_USERS_HOST}/`,
    `https://evil.${sibling}/`,
    "http://127.0.0.1:8787/",
    `ws://${PD_USERS_HOST}/`,
    "not a url",
    "",
    null,
    undefined,
    42,
  ]) {
    assert.equal(isPdOrigin(u), false, String(u));
    assert.equal(pdOriginOf(u), null, String(u));
    assert.throws(() => assertPdOrigin(u), { code: "PD_ORIGIN" }, String(u));
  }
});

test("the refusal names the origin only, never a path or query that could carry a secret", () => {
  try {
    assertPdOrigin("https://evil.example/steal?key=pdk_secret");
    assert.fail("should throw");
  } catch (e) {
    assert.equal(e.code, "PD_ORIGIN");
    assert.match(e.message, /https:\/\/evil\.example/);
    assert.doesNotMatch(e.message, /pdk_|steal|key=/);
  }
});
