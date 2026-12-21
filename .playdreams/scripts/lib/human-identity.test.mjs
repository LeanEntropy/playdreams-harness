// The human's identity in the studio: the GitHub login (from the PD key file identity, never the
// key) labels the header and stamps records as github:<login>; unknown falls back to "You".
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderShell, viewerBadge } from "../sprite-studio-shell.mjs";
import { humanActorId, humanLabel, ownerLogin } from "./human-identity.mjs";

test("a known login is the label and the record actor", () => {
  assert.equal(humanLabel("octo-cat"), "octo-cat");
  assert.equal(humanActorId("octo-cat", "human:studio-ui"), "github:octo-cat");
  const badge = viewerBadge("octo-cat");
  assert.match(badge, /<span class="nav-av">O<\/span><span class="t">octo-cat<\/span>/);
  const header = /<header class="topbar">([\s\S]*?)<\/header>/.exec(
    renderShell({ route: "images", login: "octo-cat" }),
  )[1];
  assert.match(header, /<span class="t">octo-cat<\/span>/);
  assert.doesNotMatch(header, /reviewer/, "no generic role label any more");
});

test("unknown (not signed in) falls back to You and the route's generic actor", () => {
  for (const login of [null, undefined, "unknown-but-$bad", ""]) {
    assert.equal(humanLabel(login), "You");
    assert.equal(humanActorId(login, "human:studio-ui"), "human:studio-ui");
  }
  assert.match(viewerBadge(null), /<span class="nav-av">Y<\/span><span class="t">You<\/span>/);
  assert.equal(ownerLogin({ read: () => null }), null, "no key file");
  assert.equal(ownerLogin({ read: () => ({ identity: { login: "octo" } }) }), "octo");
  assert.equal(ownerLogin({ read: () => ({ identity: { login: "<x>" } }) }), null);
});

test("the label is escaped: a login can never inject markup", () => {
  const evil = '<img src=x onerror=alert(1)>"';
  assert.equal(humanLabel(evil), "You", "not a GitHub login shape: never shown");
  // Even a value that reached the badge directly is escaped.
  const html = viewerBadge.call(null, "a&b");
  assert.doesNotMatch(html, /a&b/);
  assert.doesNotMatch(viewerBadge(evil), /<img/);
});
