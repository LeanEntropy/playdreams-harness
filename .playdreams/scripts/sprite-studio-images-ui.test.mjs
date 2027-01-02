// The Images page's view module and wiring: controls render from the shared facet constant, every
// interpolated value is escaped, the Create form's bodies pass the real HTTP boundary, and a paid
// Generate goes through the existing approval card (studio-approval.js via the chat) rather than a
// card of its own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { parseEstimateBody, parseGenerateBody } from "./sprite-studio-api-image-body.mjs";
import {
  createBodies,
  createModels,
  listQuery,
  renderCreate,
  renderDetail,
  renderFilters,
  renderGrid,
  renderImageDetail,
} from "./sprite-studio-assets/images-view.js";
import { APPROVED, IMAGE_FILTER_FACETS } from "./sprite-studio-assets/studio-reducer.js";
import { listBackends } from "./sprite-studio-backends.mjs";

const read = (f) => readFileSync(new URL(`./sprite-studio-assets/${f}`, import.meta.url), "utf8");
const env = { OPENAI_API_KEY: "sk-x", RUNCOMFY_TOKEN: "r-x" };
const backends = () => listBackends(resolveConfig(buildConfig(env), env));
const ITEM = {
  imageId: "i-007",
  displayName: '<b>"hero"</b>',
  subject: "hero",
  op: "generate",
  approved: true,
  usd: 0.04,
  model: "gpt-image-2.5-flare",
  w: 64,
  h: 32,
  url: "/media/art-studio/image/i-007.png",
};

test("the filter controls render from IMAGE_FILTER_FACETS, in order, as one studio_filter form", () => {
  const html = renderFilters({ subject: { hero: 2 }, op: { generate: 2 } }, { subject: "hero" });
  assert.match(html, /<form [^>]*id="im-filters" data-action="studio_filter"/);
  const names = [...html.matchAll(/<(?:select|input)[^>]* name="([a-z]+)"/g)].map((m) => m[1]);
  // The Gallery's layout: Search on top, then the page's dropdowns, the dates and Sort (page-local).
  assert.deepEqual(names, ["text", ...IMAGE_FILTER_FACETS.filter((k) => k !== "text"), "sort"]);
  assert.doesNotMatch(html, /g-field/, "compact: each label sits inside its control (g-pill)");
  assert.match(html, /<option value="hero" selected>hero \(2\)<\/option>/);
  const approved = /<select name="approved"[^>]*>([\s\S]*?)<\/select>/.exec(html)[1];
  assert.deepEqual(
    [...approved.matchAll(/value="([^"]*)"/g)].map((m) => m[1]),
    APPROVED,
  );
});

test("the list query carries only the set facets plus paging", () => {
  assert.equal(
    listQuery({ subject: "hero", tag: "", approved: "no" }, 60),
    "images?subject=hero&approved=no&sort=newest&offset=60&limit=60",
  );
});

test("tiles escape untrusted text, select through studio_select and never set src", () => {
  const html = renderGrid([ITEM], ["i-007"]);
  assert.doesNotMatch(html, /<b>"hero"/);
  assert.match(html, /&lt;b&gt;&quot;hero&quot;&lt;\/b&gt;/);
  assert.match(html, /data-action="studio_select" data-image="i-007"/);
  assert.match(html, /class="g-tile im-tile sel"/);
  // A tile loads the server thumbnail, with the full image as its fallback (media-thumb test).
  assert.match(
    html,
    /data-src="\/media\/art-studio\/image\/i-007\.png\?s=256" data-fallback="\/media\/art-studio\/image\/i-007\.png"/,
  );
  assert.doesNotMatch(html, /\ssrc=/);
  assert.match(html, /approved/);
});

test("the image detail is the Gallery's drawer: record, lineage links, escaped, never src", () => {
  const rec = {
    ...ITEM,
    tags: ["<t>"],
    createdAt: "2026-11-01T10:00:00Z",
    generation: { prompt: "<p>" },
  };
  const html = renderImageDetail(rec, {
    parents: [{ imageId: "i-003", role: "source" }],
    children: [{ imageId: "i-009", role: "ref" }],
  });
  assert.match(html, /^<div class="g-detail im-image">/);
  assert.match(html, /<div class="g-dhead">[\s\S]*id="im-close"/);
  assert.match(html, /<dl class="g-dl">/);
  assert.match(
    html,
    /<dt>Parents<\/dt><dd><a href="#" class="g-link" data-image="i-003">i-003<\/a>/,
  );
  assert.match(html, /<dt>Children<\/dt><dd><a href="#" class="g-link" data-image="i-009">/);
  assert.match(html, /<span class="badge ok">approved<\/span>/);
  assert.match(html, /&lt;t&gt;/);
  assert.match(html, /<pre class="g-prompt">&lt;p&gt;<\/pre>/);
  assert.doesNotMatch(html, /<b>"hero"|<t>|<p>/);
  assert.doesNotMatch(html, /\ssrc=/);
  assert.match(renderImageDetail(ITEM, null), /<dt>Parents<\/dt><dd><span class="dim">loading/);
  assert.match(
    renderImageDetail(ITEM, false),
    /<dt>Children<\/dt><dd><span class="dim">unavailable/,
  );
  assert.match(
    renderImageDetail(ITEM, { parents: [], children: [] }),
    /<dt>Parents<\/dt><dd><span class="dim">none/,
  );
});

test("Edit from this: the Create form carries the source and the generate body names it", () => {
  assert.match(renderImageDetail(ITEM), /data-edit="i-007">Edit from this</);
  assert.match(renderImageDetail(ITEM), /data-create>New image</);
  const html = renderCreate({ backends: backends(), form: { fromImageId: "i-007" } });
  assert.match(html, /<input type="hidden" name="fromImageId" value="i-007"[^>]*>/);
  assert.match(html, /Edits <b>i-007<\/b>/);
  const form = { subject: "hero", prompt: "night", fromImageId: "i-007" };
  const { estimate, generate } = createBodies(form, backends());
  assert.equal(generate.fromImageId, "i-007");
  assert.equal(estimate.fromImageId, undefined, "the estimate is the shape only");
  assert.equal(parseGenerateBody(generate).fromImageId, "i-007", "passes the real boundary");
  for (const bad of ["", "i-7", "../x", 7])
    assert.equal(
      createBodies({ ...form, fromImageId: bad }, backends()).generate.fromImageId,
      undefined,
    );
  assert.doesNotMatch(renderCreate({ backends: backends(), form: {} }), /fromImageId/);
});

test("no stage: the page has one detail panel, no list | stage split and no view toolbar", () => {
  const page = read("images.js");
  assert.doesNotMatch(page, /im-stage|im-ws|im-list|renderStage|data-zoom|data-bg/);
  assert.match(page, /wireLightbox\(detail[,)]/, "the detail preview opens full screen");
  assert.match(page, /images\/\$\{encodeURIComponent\(id\)\}\/lineage/, "the detail loads lineage");
  assert.doesNotMatch(read("images-view.js"), /renderStage|im-stage|im-tools/);
});

test("Create offers keyed models only, never an edit model that needs a reference", () => {
  const models = createModels(backends());
  assert.ok(models.some((m) => m.id === "gpt-image-2.5-flare"));
  assert.equal(
    models.find((m) => m.backend === "google"),
    undefined,
    "no key, not offered",
  );
  assert.equal(
    models.find((m) => m.refsRequired),
    undefined,
  );
  const html = renderDetail({
    backends: backends(),
    quote: { usd: 0.25, count: 2, model: "gpt-image-2.5-flare" },
  });
  assert.match(html, /role="tab" aria-selected="true">Create</);
  assert.match(html, /Generate &middot; \$0\.25/);
  assert.match(renderCreate({ backends: [] }), /id="im-generate" disabled/);
});

test("a model whose provider key is missing is listed disabled with (no token), no banner", () => {
  const html = renderCreate({ backends: backends() });
  const opt = html.match(
    /<option value="google\|gemini-3\.1-flash-image"[^>]*>[^<]*<\/option>/,
  )?.[0];
  assert.ok(opt, "the keyless google model is still listed");
  assert.match(opt, /\sdisabled\s/);
  assert.match(opt, /class="im-nokey"/);
  assert.match(opt, /title="Set GEMINI_API_KEY in \.env to use this model"/);
  assert.match(opt, />Nano Banana 2 \(Gemini 3\.1 Flash Image\) \(no token\)</);
  assert.doesNotMatch(html, /not set in \.env|no token for/);
  assert.doesNotMatch(html, /RUNCOMFY_TOKEN/, "a keyed backend is not mentioned");
  assert.doesNotMatch(html, /im-hint/, "a configured box shows no hint");
  assert.doesNotMatch(
    html.match(/<option value="openai\|gpt-image-2\.5-flare"[^>]*>/)[0],
    /disabled/,
  );
});

test("with no provider key at all, one small hint says how to add one", () => {
  const none = listBackends(resolveConfig(buildConfig({}), {}));
  const html = renderCreate({ backends: none });
  const hints = html.match(/class="dim im-hint"/g) ?? [];
  assert.equal(hints.length, 1);
  assert.match(html, /Add OPENAI_API_KEY, GEMINI_API_KEY, RUNCOMFY_TOKEN to the project \.env/);
  assert.doesNotMatch(html, /not set in \.env/);
});

test("the Create form's bodies pass the real estimate and generate boundary", () => {
  const form = {
    subject: "title-banner",
    prompt: " a banner ",
    model: "openai|gpt-image-2.5-flare",
    size: "1024x1536",
    quality: "medium",
    background: "opaque",
    count: "3",
  };
  const { estimate, generate } = createBodies(form, backends());
  assert.deepEqual(parseEstimateBody(estimate), {
    backend: "openai",
    model: "gpt-image-2.5-flare",
    size: "1024x1536",
    quality: "medium",
    count: 3,
  });
  const g = parseGenerateBody(generate);
  assert.equal(g.subject, "title-banner");
  assert.equal(g.characterId, null);
  assert.equal(g.prompt, "a banner");
  assert.equal(createBodies({ ...form, count: "99" }, backends()).generate.count, 8);
});

test("a paid Generate waits on the existing approval card, then retries with x-pd-approval", () => {
  const page = read("images-create.js"); // the Create panel, split out of images.js
  assert.match(page, /NEEDS_CONFIRMATION/);
  assert.match(page, /"x-pd-approval"/);
  assert.match(page, /addEventListener\("ss:approval"/);
  assert.doesNotMatch(
    page,
    /approvalCards|sc-approval/,
    "no second card: the chat's card is the one",
  );
  const chat = read("studio-chat.js");
  assert.match(chat, /new CustomEvent\("ss:approval"/, "the chat re-announces each approval card");
});

test("the image detail carries Work on this for the selected collection image", () => {
  assert.match(renderImageDetail(ITEM), /data-action="studio_work_on" data-image="i-007"/);
});

test("the detail preview opens full screen from its own full-resolution media URL", () => {
  assert.match(
    renderImageDetail(ITEM),
    /data-src="\/media\/[a-z-]+\/image\/i-007\.png" data-full="\/media\/[a-z-]+\/image\/i-007\.png" tabindex="0"/,
  );
});

test("a parent with a role renders its reference thumbnail button (lightbox to the full image)", () => {
  const html = renderImageDetail(ITEM, {
    parents: [
      { imageId: "i-003", role: "source" },
      { imageId: "not-an-id", role: "ref" },
    ],
    children: [],
  });
  assert.match(
    html,
    /<button type="button" class="g-ref-btn checker im-ref" data-full="\/media\/art-studio\/image\/i-003\.png"/,
  );
  assert.equal((html.match(/class="g-ref-btn/g) ?? []).length, 1, "a malformed id gets no button");
});
