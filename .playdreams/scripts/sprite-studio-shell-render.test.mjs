import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { ASSET_PREFIX, renderShell, SHELL_ASSETS, SHELL_PATHS } from "./sprite-studio-shell.mjs";

const TOKEN = "t".repeat(64);
// Derived, never re-listed: a second hand-copied vocabulary is a defect waiting to happen.
const ROUTES = Object.keys(SHELL_PATHS);

const fileFor = (name) => new URL(`./${SHELL_ASSETS[name][0]}/${name}`, import.meta.url);
const MANAGED = new Set(
  (
    JSON.parse(readFileSync(new URL("../template-manifest.json", import.meta.url), "utf8")).managed
      .files || []
  ).map((p) => p.replaceAll("\\", "/")),
);

test("only the studio destination is served — the deny list is prefix-based, so it needs no edit", () => {
  // A route is declared only once its page module exists (Images now does; the old Image library
  // route stays withdrawn). Everything under /art-studio stays private regardless
  // (isPrivatePath is by prefix).
  assert.deepEqual(SHELL_PATHS, {
    images: "/art-studio/images",
    models: "/art-studio/3d",
    studio: "/art-studio",
    characters: "/art-studio/characters",
    gallery: "/art-studio/gallery",
    settings: "/art-studio/settings",
    keys: "/art-studio/keys",
  });
  assert.equal(ASSET_PREFIX, "/art-studio/assets/");
  for (const p of [...Object.values(SHELL_PATHS), ASSET_PREFIX])
    assert.ok(p === "/art-studio" || p.startsWith("/art-studio/"), p);
});

test("the chrome is the Companion's own, linked and not copied", () => {
  const html = renderShell({ route: "studio" });
  assert.match(html, /<body class="sprite-studio"( data-theme="light")?>/);
  assert.match(html, /href="\/art-studio\/assets\/companion\.css"/);
  assert.match(html, /href="\/art-studio\/assets\/sprite-studio\.css"/);
  assert.match(html, /href="\/art-studio\/assets\/sprite-studio-workspace\.css"/);
  assert.match(html, /class="topbar"/);
  assert.equal(
    /class="sidebar"/.test(html),
    false,
    "the nav lives in the header, not a left column",
  );
  assert.match(html, /class="theme-toggle"/);
  assert.equal(/<body[^>]*\bdark\b/.test(html), false, "the page loads light");
});

test("the shell brands as Art Studio, not the Companion review tool", () => {
  const html = renderShell({ route: "studio" });
  assert.match(html, /class="brand-name">PlayDreams<\/span><span class="brand-sub">Art Studio</);
  // Every page title names the tool; the Sprites page keeps its own name.
  assert.match(html, /<title>Sprites &middot; Art Studio<\/title>/);
  for (const [route, title] of [
    ["images", "Images"],
    ["gallery", "Gallery"],
    ["settings", "Settings"],
    ["keys", "Keys"],
  ])
    assert.match(renderShell({ route }), new RegExp(`<title>${title} &middot; Art Studio</title>`));
  assert.doesNotMatch(html, /Sprite Studio/);
  // The studio has no Home entry: Gallery is its landing page (the Companion keeps its own Home).
  assert.doesNotMatch(html, /id="nav-home"/);
  assert.equal(/>Companion</.test(html), false, "no user-visible 'Companion' branding remains");
});

test("no shell embeds a copy of the design system — it is linked, always", () => {
  for (const route of ROUTES) {
    const html = renderShell({ route });
    // A <style> block or a token declaration in the document IS the second copy. The mockup has
    // to inline companion.css because it is served from above that file; a shell served from the
    // same origin has no such excuse, and two copies drift silently.
    assert.equal(/<style[\s>]/.test(html), false, route);
    assert.equal(/:root\s*\{/.test(html), false, route);
    assert.equal(/--[a-z-]+\s*:/.test(html), false, route);
    assert.equal(/Hanken Grotesk|Geist Mono/.test(html), false, route);
    assert.equal(/\sstyle="/.test(html), false, `${route}: no inline style either`);
  }
});

test("every asset a shell asks for is on the allowlist — a shell cannot open a fourth door", () => {
  for (const route of ROUTES) {
    const urls = (renderShell({ route }).match(/(?:href|src)="([^"]*)"/g) ?? []).map((a) =>
      a.slice(a.indexOf('"') + 1, -1),
    );
    const linked = urls.filter((u) => /\.(css|js)$/.test(u));
    assert.ok(linked.length >= 4, `${route}: three sheets and a page script`);
    for (const u of linked) {
      assert.ok(u.startsWith(ASSET_PREFIX), `${route}: ${u} is served from the private prefix`);
      assert.ok(Object.hasOwn(SHELL_ASSETS, u.slice(ASSET_PREFIX.length)), `${route}: ${u}`);
    }
  }
});

test("the header nav names the one served studio and no withdrawn destination", () => {
  const html = renderShell({ route: "studio" });
  const header = /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)?.[1] ?? "";
  // One header line: brand, Gallery · Images · Sprites, theme toggle, the viewer.
  for (const part of [
    'class="brand"',
    'id="ss-nav"',
    'id="nav-sprite"',
    'id="nav-gallery"',
    "theme-toggle",
    '<span class="t">You</span>',
  ])
    assert.ok(header.includes(part), `the header holds ${part}`);
  assert.doesNotMatch(header, /class="icon-btn menu"/, "the nav never folds behind a menu button");
  assert.match(html, /id="nav-sprite"[^>]*href="\/art-studio"/);
  assert.match(html, /id="nav-sprite"[^>]*class="[^"]*active/);
  // The withdrawn destinations leave no dead nav links behind — a link to a 404 page is itself a
  // broken page. When their modules land the nav items and these assertions come back with them.
  assert.equal(
    /id="nav-image"/.test(html),
    false,
    "no Image Studio link while its module is absent",
  );
  assert.equal(
    /id="nav-library"/.test(html),
    false,
    "no Image library link while its module is absent",
  );
});

test("the Settings gear follows the theme toggle, last before the viewer, outside the nav links", () => {
  for (const route of ROUTES) {
    const header =
      /<header class="topbar">([\s\S]*?)<\/header>/.exec(renderShell({ route }))?.[1] ?? "";
    const nav = /<nav class="top-nav"[^>]*>([\s\S]*?)<\/nav>/.exec(header)?.[1] ?? "";
    assert.doesNotMatch(
      nav,
      /nav-settings|nav-gear/,
      `${route}: the nav links no longer hold the gear`,
    );
    // Top-level controls after the spacer, in order: theme toggle, gear, viewer badge.
    const tail = header.slice(header.indexOf('class="topbar-spacer"'));
    const order = [...tail.matchAll(/class="(theme-toggle|nav-item nav-gear[^"]*|ss-who)"/g)].map(
      (m) => (m[1].split(" ")[0] === "nav-item" ? "gear" : m[1]),
    );
    assert.deepEqual(order, ["theme-toggle", "gear", "ss-who"], route);
    // The Keys link sits beside the gear, just before it (Keys plan D6).
    const keysLink = /<a id="nav-keys"[^>]*>/.exec(tail)?.[0] ?? "";
    assert.match(keysLink, /class="nav-item nav-keys[^"]*" href="\/art-studio\/keys"/, route);
    assert.match(keysLink, /data-action="studio_navigate" data-tab="keys"/, route);
    assert.ok(tail.indexOf('id="nav-keys"') < tail.indexOf('id="nav-settings"'), route);
    assert.equal(/aria-current="page"/.test(keysLink), route === "keys", route);
    const gear = /<a id="nav-settings"[^>]*>/.exec(tail)?.[0] ?? "";
    assert.match(gear, /href="\/art-studio\/settings"/, route);
    assert.match(gear, /title="Settings"/, route);
    assert.match(gear, /data-action="studio_navigate" data-tab="settings"/, route);
    assert.match(
      tail,
      /<\/a>\s*<div class="ss-who"/,
      `${route}: nothing between the gear and the viewer`,
    );
    assert.equal(/class="nav-item nav-gear active"/.test(gear), route === "settings", route);
    assert.equal(/aria-current="page"/.test(gear), route === "settings", route);
  }
  assert.match(
    renderShell({ route: "settings" }),
    /<span class="t">Settings<\/span>/,
    "the label stays for screen readers",
  );
});

test("exactly one destination is active, and it is this one, on every route", () => {
  for (const route of ROUTES) {
    const html = renderShell({ route });
    assert.equal((html.match(/class="nav-item[^"]*\bactive\b/g) ?? []).length, 1, route);
  }
  assert.match(renderShell({ route: "studio" }), /id="nav-sprite" class="nav-item active"/);
});

test("the ten-stage rail is gone from every shell", () => {
  for (const route of ROUTES) {
    const html = renderShell({ route });
    assert.equal(/Library &gt; Reference &gt; Actions/.test(html), false, route);
    assert.equal(/ss-rail|stage rail/i.test(html), false, route);
  }
});

test("crumbs name the destination, not a stage", () => {
  // The active nav item is the crumb parent; the page's own leaf follows it in the same line.
  assert.match(
    renderShell({ route: "studio" }),
    /id="nav-sprite" class="nav-item active"[\s\S]*?<\/nav>\s*<div class="crumbs"><span class="sep">\/<\/span><b id="crumb-leaf">Subjects/,
  );
  assert.equal(
    /class="crumbs"/.test(renderShell({ route: "gallery" })),
    false,
    "Gallery is its own leaf",
  );
});

test("an unknown route is a programming error, not a blank page", () => {
  // "library" is among the unknown: a route with no module is not renderable.
  for (const route of ["nope", "", null, undefined, "__proto__", "constructor", "library"])
    assert.throws(() => renderShell({ route }), /route/i, String(route));
});

test("the shell takes the keys into memory, stores and inlines none, and reads none from the address", () => {
  const html = renderShell({ route: "studio" });
  assert.match(html, /window\.SS_PAGE = Object\.freeze\(keys\)/);
  // The page's anchor is kept as it is. Nothing else looks at it.
  assert.equal(html.split("location.hash").length, 2);
  assert.match(html, /replaceState\(.*location\.hash \?\? ""\)\)/);
  assert.deepEqual(
    [...new Set([...html.matchAll(/sessionStorage\.setItem\("(\w+)"/g)].map((m) => m[1]))].sort(),
    ["ssGen", "ssOpener", "ssSigningIn", "ssTab"],
    "what the browser saves: none of these is a key",
  );
  const common = readFileSync(
    new URL("./sprite-studio-assets/ss-common.js", import.meta.url),
    "utf8",
  );
  assert.match(common, /SS_PAGE\?\.linkToken/);
  assert.match(common, /X-Sprite-Studio-Token/);
  assert.equal(html.includes(TOKEN), false, "the token is never baked into the HTML");
  // The 2D-only fact lives in the help doc (_art-studio.md), not as page chrome.
  assert.doesNotMatch(html, /ss-foot|does not do 3D/i);
});

test("each destination loads exactly its own page script, plus the shared theme and chat modules", () => {
  // theme.js (dark<->light toggle) and studio-chat.js (the chat pane the shell owns on every page,
  // studio-chat-every-page.test.mjs) are shared by every route; the PAGE script is what must be
  // unique per destination, so it is asserted with the shared modules filtered out.
  const shared = new Set(["assets/theme.js", "assets/studio-chat.js"]);
  const scripts = (route) =>
    // Script tags only: the head's modulepreload links name the graph, they are not page scripts.
    [...renderShell({ route }).matchAll(/<script[^>]* src="\/art-studio\/(assets\/[a-z-]+\.js)"/g)]
      .map((m) => m[1])
      .filter((s) => !shared.has(s));
  assert.deepEqual(scripts("studio"), ["assets/studio.js"]);
  // Every route also loads the shared theme module.
  for (const route of ROUTES)
    assert.match(renderShell({ route }), /src="\/art-studio\/assets\/theme\.js"/, route);
});

test("the dark design layer is linked last, before the page script", () => {
  const html = renderShell({ route: "studio" });
  assert.ok(
    html.indexOf("assets/sprite-studio-dark.css") >
      html.indexOf("assets/sprite-studio-workspace.css"),
  );
  assert.ok(html.indexOf("assets/sprite-studio-dark.css") < html.indexOf("<script"));
});

test("the bootstrap strips the code but keeps the rest of the query, which the picker routes on", () => {
  assert.match(
    renderShell({ route: "studio" }),
    /q\.delete\("code"\); const s = q\.toString\(\); history\.replaceState\(null, "", location\.pathname \+ \(s \? "\?" \+ s : ""\) \+ \(location\.hash \?\? ""\)\)/,
  );
});

// The guard the Image-Studio/library regression asks for: a shell may declare a route ONLY when
// every stylesheet and script it then emits actually exists on disk — so a page whose module was
// never written (images.js, image-library.js) can never be served as a 200 whose <script> 404s,
// even though the asset name is emitted dynamically and so dodges any static import scan. And every
// asset shipped into game projects (the sprite-studio-assets dir) must be in the manifest allowlist,
// or it fails to copy and the served page 404s in the installed project instead.
test("every asset a shell emits — its page script included — exists on disk and, if shipped, is in the manifest", () => {
  for (const route of ROUTES) {
    const html = renderShell({ route });
    // A tab mounted by an inline module (3D Character Studio) imports its modules instead of
    // linking them; a stock plugin's page script (`<id>/<leaf>`) is served from its own folder.
    const all = [
      ...html.matchAll(
        /(?:(?:href|src)=|import |from )"\/art-studio\/assets\/([a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)?\.(?:css|js))"/g,
      ),
    ].map((m) => m[1]);
    const plugin = all.filter((n) => n.includes("/"));
    for (const p of plugin) {
      const [id, leaf] = p.split("/");
      const file = new URL(`../studio-plugins/${id}/client/${leaf}`, import.meta.url);
      assert.ok(existsSync(file), `${route}: plugin page script ${p} exists on disk`);
    }
    const emitted = all.filter((n) => !n.includes("/"));
    // The page script (META.script) and the shared theme module are always among the emitted set.
    assert.ok(emitted.includes("theme.js"), `${route}: the shared theme module is emitted`);
    assert.ok(
      plugin.length > 0 || emitted.some((n) => n.endsWith(".js") && n !== "theme.js"),
      `${route}: a page script is emitted`,
    );
    for (const name of emitted) {
      assert.ok(Object.hasOwn(SHELL_ASSETS, name), `${route}: ${name} is on the allowlist`);
      assert.ok(existsSync(fileFor(name)), `${route}: ${name} exists on disk — never a 404 module`);
      const [dir] = SHELL_ASSETS[name];
      // companion.css is served from its own canonical companion-assets location, not shipped by
      // this manifest; only the sprite-studio-assets dir is copied into game projects.
      if (dir === "sprite-studio-assets")
        assert.ok(
          MANAGED.has(`.playdreams/scripts/${dir}/${name}`),
          `${route}: ${name} is in template-manifest managed.files`,
        );
    }
  }
});
