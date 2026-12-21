import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const sheet = (name) =>
  readFileSync(new URL(`./sprite-studio-assets/${name}`, import.meta.url), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
const SHEETS = ["sprite-studio.css", "sprite-studio-workspace.css"];

/**
 * Every brace-opening prelude in a stylesheet — rule selectors AND at-rule preludes, each one
 * separately, at any nesting depth. A regex cannot do this: a lazy `[^{}]*?{` scan swallows an
 * at-rule's own opening brace and hides the first rule inside it, which is exactly the rule most
 * likely to be left unscoped. A mutation that unscopes a selector inside a media query survives
 * the regex and dies here.
 *
 * It counts braces, so it is CSS-NAIVE in three ways, none of which occurs in either sheet today:
 * a brace inside a string or url() (`content:"{"`), an `@keyframes` block (its `from`/`to` stops
 * read as unscoped preludes), and a comma inside `:is()`/`:not()` (split as two selectors). Each
 * would surface as a FALSE FAILURE here — a test limitation, not a real scoping bug. Teach the
 * walker that shape rather than weakening the assertion.
 */
function preludesOf(css) {
  const out = [];
  let buf = "";
  for (const ch of css) {
    if (ch === "{") {
      out.push(buf.replace(/\s+/g, " ").trim());
      buf = "";
    } else if (ch === "}") buf = "";
    else buf += ch;
  }
  return out.filter((s) => s !== "");
}

test("the collapse is declared, and every rule stays scoped inside it", () => {
  // The breakpoints exist. Whether they are the RIGHT values is Step 5's job, not this test's:
  // nothing here has a viewport, so nothing here can prove a layout.
  const workspace = sheet("sprite-studio-workspace.css");
  for (const w of [1300, 900])
    assert.match(workspace, new RegExp(`max-width:\\s*${w}px`), `workspace ${w}px breakpoint`);
  // Image Studio's two-pane layout collapses on its own breakpoint, in its own sheet.
  assert.match(sheet("sprite-studio.css"), /max-width:\s*1100px/);

  // Scoping holds inside a media query as well as outside one. An unscoped rule reaches the
  // Companion's other pages at exactly the widths nobody tested. Every COMMA PART is checked:
  // "body.sprite-studio .a,.b" satisfies a whole-selector match and still leaks .b.
  for (const name of [...SHEETS, "sprite-studio-dark.css"]) {
    const selectors = preludesOf(sheet(name)).filter((s) => !s.startsWith("@"));
    assert.ok(selectors.length > 40, `${name}: ${selectors.length} selectors seen`);
    for (const selector of selectors)
      for (const part of selector.split(","))
        assert.match(part.trim(), /^body\.sprite-studio\b/, `${name}: ${part.trim()}`);
  }
});

test("the studio sheets consume the design system's tokens and never redefine them", () => {
  for (const name of SHEETS) {
    const css = sheet(name);
    assert.equal(
      /(^|[;{\s])--[a-z0-9-]+\s*:/.test(css),
      false,
      `${name}: no second token definition`,
    );
    assert.equal(/@import|@font-face/.test(css), false, `${name}: no second copy of anything`);
    assert.ok(css.includes("var(--"), `${name}: built from the Companion's tokens`);
    // The only literal colours the lifted rules carry: the #FF00FF chroma key (pipeline DATA)
    // and #fff on accent fills. Anything else would be a design-system bypass.
    const literals = new Set((css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).map((h) => h.toUpperCase()));
    assert.deepEqual(
      [...literals].sort(),
      name === "sprite-studio.css" ? ["#FF00FF", "#FFF"] : ["#FFF"],
    );
  }
});

test("the studio sheets stay under the file-size cap", () => {
  for (const name of [...SHEETS, "sprite-studio-dark.css"]) {
    const lines = readFileSync(
      new URL(`./sprite-studio-assets/${name}`, import.meta.url),
      "utf8",
    ).split("\n").length;
    assert.ok(lines <= 300, `${name}: ${lines} lines`);
  }
});

// Every literal colour lives in a token block, and each token block is scoped to body.sprite-studio.
// There are two now — the dark BASE and the light data-theme override — and that is the only reason
// the count is two rather than one: a stray literal outside a token block, or a THIRD unscoped token
// rule, still dies here.
const tokenRulesOf = (css) =>
  [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, , body]) =>
    /(^|[;\s])--[a-z0-9-]+\s*:/.test(body),
  );

test("the theme layer redefines tokens in scoped body.sprite-studio blocks, holding every literal colour", () => {
  const css = sheet("sprite-studio-dark.css");
  const tokenRules = tokenRulesOf(css);
  assert.deepEqual(
    tokenRules.map((r) => r[1].trim()),
    ["body.sprite-studio", 'body.sprite-studio[data-theme="light"]'],
  );
  let rest = css;
  for (const r of tokenRules) rest = rest.replace(r[0], "");
  assert.equal(
    /#[0-9a-fA-F]{3,8}\b/.test(rest),
    false,
    "a literal colour lives outside a token block",
  );
  assert.equal(/@import|@font-face|url\(/.test(css), false);
});

test("the light theme overrides every colour token the dark base sets, and flips color-scheme", () => {
  const css = sheet("sprite-studio-dark.css");
  const rules = tokenRulesOf(css);
  const bodyOf = (selector) => {
    const rule = rules.find((r) => r[1].trim() === selector);
    assert.ok(rule, `missing token block: ${selector}`);
    return rule[2];
  };
  const base = bodyOf("body.sprite-studio");
  const light = bodyOf('body.sprite-studio[data-theme="light"]');
  // A colour token left at its dark value would show through as an unstyled element in light mode.
  const colourTokens = (b) =>
    [...b.matchAll(/--([a-z0-9-]+)\s*:\s*#[0-9a-fA-F]{3,8}/g)].map((m) => m[1]);
  const lightNames = new Set([...light.matchAll(/--([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  for (const token of colourTokens(base))
    assert.ok(lightNames.has(token), `light theme leaves --${token} at its dark value`);
  assert.match(base, /color-scheme:\s*dark/);
  assert.match(light, /color-scheme:\s*light/);
});

test("the gallery sheet is scoped, token-only and under the cap", () => {
  const css = sheet("sprite-studio-gallery.css");
  for (const selector of preludesOf(css).filter((s) => !s.startsWith("@")))
    for (const part of selector.split(","))
      assert.match(part.trim(), /^body\.sprite-studio\b/, part.trim());
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, "no literal colour: tokens only");
  assert.equal(/(^|[;{\s])--[a-z0-9-]+\s*:/.test(css), false, "no token redefinition");
  assert.equal(/@import|@font-face|url\(/.test(css), false);
});
