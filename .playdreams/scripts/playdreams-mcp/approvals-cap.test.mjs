// The auto-approve cap is per link: keyed by the calling link's linkId as the host authenticated
// it (the link route's path), never an argument. The page-key cap route names its target link; no
// target is refused; the default per link is 0 (off). A request without a link identity (a page
// route, a button) never touches any cap. Every spend here is a spy: no backend, $0.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { invoke } from "./action-registry.mjs";
import { CAP_ROUTE, createApprovals, PAGE_KEY_HEADER } from "./approvals.mjs";
import { LINK_SECRET_HEADER } from "./live-stream.mjs";
import { httpRequest, pageHeaders, serveRoutes } from "./studio-testkit.mjs";

const PAGE_KEY = "p".repeat(64);
const ENTRY = {
  name: "art_fixture_paid",
  kind: "domain",
  paid: true,
  destructive: false,
  description: "a paid fixture",
  schema: { type: "object", additionalProperties: false, properties: { n: { type: "integer" } } },
  quote: () => ({ usd: 0.4, model: "m1", count: 1 }),
  handler: (_a, deps, meta) => {
    deps.reserve(meta);
    return { reserved: true };
  },
};

async function setup() {
  const calls = [];
  const cards = [];
  const approvals = createApprovals({
    pageKey: () => srv.ctx.pageKey,
    broadcast: (event, data) => cards.push({ event, data }),
  });
  const deps = { reserve: (meta) => calls.push(meta) };
  const run = (meta, args = {}) =>
    invoke(ENTRY.name, args, meta, { actions: [ENTRY], deps, approvals });
  const srv = await serveRoutes({ approvals, invoke: (_n, a, m) => run(m, a) });
  for (const linkId of ["lnk_a", "lnk_b"]) srv.hub.register({ linkId, client: "claude" });
  const keyed = pageHeaders(srv, { [PAGE_KEY_HEADER]: srv.ctx.pageKey });
  const setCap = (body, headers = keyed) =>
    httpRequest(srv.port, { method: "POST", path: CAP_ROUTE, headers, body });
  const viaLink = async (linkId) => {
    const r = await httpRequest(srv.port, {
      method: "POST",
      path: `/api/link/${linkId}/action/${ENTRY.name}`,
      headers: pageHeaders(srv, { [LINK_SECRET_HEADER]: srv.hub.secretOf(linkId) }),
      body: { args: {} },
    });
    assert.equal(r.status, 200, r.text);
    return r.json.result;
  };
  return { approvals, calls, cards, srv, keyed, setCap, viaLink, run };
}

test("the cap route needs the page key and a registered target link", async () => {
  const s = await setup();
  try {
    assert.equal((await s.setCap({ linkId: "lnk_a", usd: 1 }, pageHeaders(s.srv))).status, 403);
    const none = await s.setCap({ usd: 1 });
    assert.equal(none.status, 400, none.text);
    assert.equal(none.json.code, "NO_TARGET_LINK");
    const unknown = await s.setCap({ linkId: "lnk_zz", usd: 1 });
    assert.equal(unknown.status, 404, unknown.text);
    for (const usd of [-1, "1", 1e9, null])
      assert.equal((await s.setCap({ linkId: "lnk_a", usd })).status, 400);
    const ok = await s.setCap({ linkId: "lnk_a", usd: 1 });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.json.cap, { linkId: "lnk_a", usd: 1, spentUsd: 0 });
    const got = await httpRequest(s.srv.port, { path: CAP_ROUTE, headers: s.keyed });
    assert.deepEqual(
      got.json.caps.map((c) => [c.linkId, c.usd]),
      [["lnk_a", 1]],
    );
    assert.deepEqual(
      got.json.links.map((l) => l.linkId),
      ["lnk_a", "lnk_b"],
      "the picker lists the links",
    );
  } finally {
    await s.srv.close();
  }
});

test("a cap set for link A never auto-approves link B; spent state is per link", async () => {
  const s = await setup();
  try {
    assert.equal((await s.viaLink("lnk_a")).status, "needs_confirmation", "default cap is 0");
    await s.setCap({ linkId: "lnk_a", usd: 1 });
    assert.equal((await s.viaLink("lnk_b")).status, "needs_confirmation", "B has no cap");
    assert.deepEqual(await s.viaLink("lnk_a"), { reserved: true });
    assert.deepEqual(await s.viaLink("lnk_a"), { reserved: true });
    assert.equal((await s.viaLink("lnk_a")).status, "needs_confirmation", "A's cap is spent");
    await s.setCap({ linkId: "lnk_b", usd: 0.5 });
    assert.deepEqual(await s.viaLink("lnk_b"), { reserved: true }, "B spends its own cap");
    assert.equal(s.calls.length, 3);
    assert.deepEqual(
      s.calls.map((m) => m.linkId),
      ["lnk_a", "lnk_a", "lnk_b"],
    );
    assert.equal(s.approvals.getCap("lnk_a").spentUsd, 0.8);
    assert.equal(s.approvals.getCap("lnk_b").spentUsd, 0.4);
  } finally {
    await s.srv.close();
  }
});

test("requests without a link identity, and page-key requests, never touch a cap", async () => {
  const s = await setup();
  try {
    await s.setCap({ linkId: "lnk_a", usd: 1 });
    assert.equal((await s.run({ via: "mcp" })).status, "needs_confirmation", "no linkId: no cap");
    const route = await s.approvals.gateRequest(
      {},
      { name: ENTRY.name, opArgs: {}, quote: { usd: 0.4 } },
    );
    assert.equal(route.status, "needs_confirmation", "a page route carries no link identity");
    assert.deepEqual(await s.run({ via: "ui", pageKey: s.srv.ctx.pageKey }), { reserved: true });
    assert.equal(
      s.approvals.getCap("lnk_a").spentUsd,
      0,
      "the artist's own click is its own approval",
    );
  } finally {
    await s.srv.close();
  }
});

test("the page cap control names its target session and sets text with textContent only", () => {
  const src = readFileSync(
    new URL("../sprite-studio-assets/studio-approval.js", import.meta.url),
    "utf8",
  );
  assert.match(src, /post\(CAP_ROUTE, \{ linkId: pick\.value, usd:/);
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML/);
});

test("the cap control labels its own controls and the session selects stay inside the panel", () => {
  const read = (f) =>
    readFileSync(new URL(`../sprite-studio-assets/${f}`, import.meta.url), "utf8");
  const src = read("studio-approval.js");
  // Each label is a real <label> bound by id to the control it names.
  assert.match(src, /pick\.id = "sc-cap-link"/);
  assert.match(
    src,
    /el\("label", "sc-sub", "Auto-approve for session"\);\s*linkLabel\.htmlFor = pick\.id;/,
  );
  assert.match(src, /input\.id = "sc-cap-input"/);
  assert.match(src, /el\("label", null, "up to \$"\);\s*amountLabel\.htmlFor = input\.id;/);
  // The cap lives in the chat settings menu, never above the conversation.
  assert.match(src, /settings\.append\(row\)/);
  // The full session label stays reachable as a tooltip once the select ellipsizes.
  assert.match(src, /pick\.title = pick\.selectedOptions\[0\]\?\.textContent/);
  const view = read("studio-chat-view.js");
  assert.match(view, /pick\.title = pick\.selectedOptions\[0\]\?\.textContent/);
  assert.match(view, /label\.htmlFor = pick\.id;/, "the move picker is labelled too");

  const css = read("studio-chat.css");
  // A top-level rule whose selector list is exactly `sel` (whitespace-insensitive).
  const rule = (sel) => {
    const esc = sel.replace(/[.*()]/g, "\\$&").replace(/,/g, ",\\s*");
    const m = css.match(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `missing rule ${sel}`);
    return m[1];
  };
  const select = rule(".sc-cap-link,.sc-move-link");
  for (const decl of [
    "min-width: 0",
    "max-width: 100%",
    "text-overflow: ellipsis",
    "white-space: nowrap",
  ]) {
    assert.ok(select.includes(decl), `session select lacks ${decl}`);
  }
  assert.match(rule(".sc-cap,.sc-move-row"), /grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(rule(".sc-cap-amount"), /flex-wrap: wrap/);
  // A docked sidebar in the page grid (column 3, after the Gallery detail), never a floating
  // box; it clips, never overflows.
  const panel = rule(".sc-panel");
  assert.match(panel, /grid-column: 3/);
  assert.match(panel, /overflow: hidden/);
  assert.match(panel, /min-width: 0/);
  assert.doesNotMatch(panel, /position: fixed/);
  // Phone width: the open chat takes the full width as the same docked column, never an overlay
  // (studio-layout.test.mjs forbids fixed/absolute positioning on the panel at any width).
  assert.match(
    css,
    /@media \(max-width: 760px\)\s*\{\s*\.sc-panel:not\(\.sc-collapsed\)\s*\{[^}]*width: 100vw/,
  );
  assert.doesNotMatch(css, /position: fixed/);
});

test("a fresh host worker (a takeover) starts with every cap at 0", () => {
  const a = createApprovals({ pageKey: PAGE_KEY });
  a.setCap({ linkId: "lnk_a", usd: 5 });
  const b = createApprovals({ pageKey: PAGE_KEY });
  assert.deepEqual(b.getCap("lnk_a"), { linkId: "lnk_a", usd: 0, spentUsd: 0 });
  assert.deepEqual(b.caps(), []);
});
