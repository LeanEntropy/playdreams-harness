// The Images page's read routes: GET images (filtered, paged, with facets), GET images/<id> and
// GET images/<id>/lineage. They answer only what they own and decline the rest to the image API.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ctxFor, NOW, request, res, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { fakeRes } from "./lib/sprite-studio-media-fixture.mjs";
import { encodePng } from "./png-codec.mjs";
import { handleImageOpsApi, imageSummary } from "./sprite-studio-api-image-ops.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { allocateImageIds, putImage } from "./sprite-studio-collection.mjs";
import { handleMedia } from "./sprite-studio-media.mjs";
import { handlePrivateRequest } from "./sprite-studio-mount.mjs";

const PNG = encodePng({ width: 4, height: 2, data: Buffer.alloc(32, 200) });
const gen = (over = {}) => ({
  backend: "openai",
  model: "gpt-image-2.5-flare",
  op: "generations",
  refs: [],
  derivedFrom: null,
  ...over,
});

/** Four images: two generated for "hero" (one an edit of the other), one approved, one upload. */
function seeded(prefix) {
  const ctx = ctxFor(prefix);
  const ids = allocateImageIds(ctx.root, 4, { now: NOW }).imageIds;
  const put = (i, over) =>
    putImage(ctx.root, {
      imageId: ids[i],
      pngBytes: PNG,
      slug: `s${i}`,
      w: 4,
      h: 2,
      source: "generated",
      billing: { usd: 0.04 },
      now: NOW,
      ...over,
    });
  put(0, { displayName: "Hero front", tags: ["hero"], generation: gen({ subject: "hero" }) });
  put(1, {
    displayName: "Hero side",
    generation: gen({
      subject: "hero",
      op: "edits",
      derivedFrom: ids[0],
      refs: [{ role: "character", imageId: ids[0] }],
    }),
  });
  put(2, {
    displayName: "Banner",
    generation: gen({ subject: "title-banner", model: "gemini-3-pro-image", backend: "google" }),
  });
  put(3, { displayName: "Upload", source: "uploaded", billing: {} });
  return { ctx, ids };
}

async function get(ctx, path, headers) {
  const r = res();
  const owned = await handleImageOpsApi(request("GET", path, undefined, headers), r, ctx);
  return { owned, r, json: () => r.json() };
}

test("GET images lists every image as a summary, newest last, with facets and a media url", async () => {
  const { ctx, ids } = seeded("ss-imgops-list-");
  const { owned, r, json } = await get(ctx, "/api/art-studio/images");
  assert.equal(owned, true);
  assert.equal(r.statusCode, 200);
  const body = json();
  assert.equal(body.total, 4);
  assert.deepEqual(
    body.items.map((i) => i.imageId),
    ids,
  );
  assert.deepEqual(body.items[0], {
    imageId: ids[0],
    displayName: "Hero front",
    subject: "hero",
    tags: ["hero"],
    op: "generate",
    approved: false,
    model: "gpt-image-2.5-flare",
    backend: "openai",
    w: 4,
    h: 2,
    usd: 0.04,
    source: "generated",
    createdAt: NOW(),
    url: `/media/art-studio/image/${ids[0]}.png`,
  });
  assert.equal(body.items[1].op, "edit");
  assert.equal(body.items[3].op, "upload");
  assert.deepEqual(body.facets.subject, { hero: 2, "title-banner": 1 });
  assert.deepEqual(body.facets.op, { generate: 2, edit: 1, upload: 1 });
  assert.equal(body.facets.model["gemini-3-pro-image"], 1);
  assert.equal(JSON.stringify(body).includes(ctx.root), false, "no store path on the wire");
});

test("GET images filters by every Images facet and pages", async () => {
  const { ctx, ids } = seeded("ss-imgops-filter-");
  const list = async (q) => (await get(ctx, `/api/art-studio/images?${q}`)).json();
  assert.deepEqual(
    (await list("subject=hero")).items.map((i) => i.imageId),
    ids.slice(0, 2),
  );
  assert.deepEqual(
    (await list("op=edit")).items.map((i) => i.imageId),
    [ids[1]],
  );
  assert.deepEqual(
    (await list("tag=hero")).items.map((i) => i.imageId),
    [ids[0]],
  );
  assert.deepEqual(
    (await list("model=gemini-3-pro-image")).items.map((i) => i.imageId),
    [ids[2]],
  );
  assert.equal((await list("approved=no")).total, 4);
  assert.equal((await list("approved=yes")).total, 0);
  assert.deepEqual(
    (await list("text=banner")).items.map((i) => i.imageId),
    [ids[2]],
  );
  const page = await list("offset=1&limit=2");
  assert.equal(page.total, 4);
  assert.deepEqual(
    page.items.map((i) => i.imageId),
    ids.slice(1, 3),
  );
  assert.equal(
    (await list("subject=hero")).facets.subject["title-banner"],
    1,
    "facets ignore filters",
  );
});

test("a malformed query is a 400, never a silent default", async () => {
  const { ctx } = seeded("ss-imgops-bad-");
  for (const q of [
    "colour=red",
    "approved=maybe",
    "limit=0",
    "limit=1000",
    "offset=-1",
    "limit=2.5",
  ]) {
    const { r, json } = await get(ctx, `/api/art-studio/images?${q}`);
    assert.equal(r.statusCode, 400, q);
    assert.equal(json().code, "BAD_FIELD", q);
  }
});

test("GET images/<id> answers the summary plus its record, without the store file path", async () => {
  const { ctx, ids } = seeded("ss-imgops-detail-");
  const { r, json } = await get(ctx, `/api/art-studio/images/${ids[1]}`);
  assert.equal(r.statusCode, 200);
  const { image } = json();
  assert.equal(image.imageId, ids[1]);
  assert.equal(image.generation.derivedFrom, ids[0]);
  assert.equal(image.sha256.length, 64);
  assert.equal(Object.hasOwn(image, "file"), false);
  const missing = await get(ctx, "/api/art-studio/images/i-999");
  assert.equal(missing.r.statusCode, 404);
  assert.equal(missing.json().code, "NOT_FOUND");
});

test("GET images/<id>/lineage names its parents and its children", async () => {
  const { ctx, ids } = seeded("ss-imgops-lineage-");
  const child = (await get(ctx, `/api/art-studio/images/${ids[1]}/lineage`)).json();
  assert.deepEqual(child.parents, [{ imageId: ids[0], role: "source" }]);
  assert.deepEqual(child.children, []);
  const parent = (await get(ctx, `/api/art-studio/images/${ids[0]}/lineage`)).json();
  assert.deepEqual(parent.parents, []);
  assert.deepEqual(parent.children, [{ imageId: ids[1], role: "source" }]);
});

test("the routes are gated, read-only, and decline what the image API owns", async () => {
  const { ctx, ids } = seeded("ss-imgops-gate-");
  const noToken = await get(ctx, "/api/art-studio/images", { [TOKEN_HEADER]: "x" });
  assert.equal(noToken.owned, true);
  assert.notEqual(noToken.r.statusCode, 200);
  for (const [method, path] of [
    ["POST", "/api/art-studio/images"],
    ["GET", "/api/art-studio/images/backends"],
    ["GET", "/api/art-studio/images/i-1"],
    ["GET", `/api/art-studio/images/${ids[0]}/nope`],
    ["GET", "/api/art-studio/images/%2e%2e/cost"],
    ["GET", "/api/art-studio/gallery"],
  ]) {
    const r = res();
    assert.equal(
      await handleImageOpsApi(request(method, path), r, ctx),
      false,
      `${method} ${path}`,
    );
    assert.equal(r.statusCode, null, `${method} ${path}: nothing written`);
  }
});

test("the mount routes GET images to these routes, and an image's bytes are served as media", async () => {
  const { ctx, ids } = seeded("ss-imgops-mount-");
  const r = res();
  await handlePrivateRequest(request("GET", "/api/art-studio/images"), r, {
    ...ctx,
    repoRoot: process.cwd(),
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().total, 4);
  const m = fakeRes();
  const mediaReq = {
    method: "GET",
    url: imageSummary({ imageId: ids[0] }).url,
    headers: { host: `127.0.0.1:${ctx.port}`, [TOKEN_HEADER]: TOKEN },
  };
  await handleMedia(mediaReq, m, ctx);
  assert.equal(m.statusCode, 200);
  assert.equal(m.headers["Content-Type"], "image/png");
  assert.deepEqual(Buffer.from(m.body), PNG);
});

test("GET images takes the Gallery's dates, sort and prompt search", async () => {
  const ctx = ctxFor("ss-imgops-sort-");
  const ids = allocateImageIds(ctx.root, 3, { now: NOW }).imageIds;
  const put = (i, name, at, prompt) =>
    putImage(ctx.root, {
      imageId: ids[i],
      pngBytes: PNG,
      slug: `s${i}`,
      w: 4,
      h: 2,
      source: "generated",
      displayName: name,
      generation: gen({ subject: "hero", prompt }),
      billing: { usd: 0.04 },
      now: () => at,
    });
  put(0, "Bravo", "2026-11-01T10:00:00.000Z", "a knight on a hill");
  put(1, "Alpha", "2026-11-03T10:00:00.000Z", "a dragon at dusk");
  put(2, "Charlie", "2026-11-02T10:00:00.000Z", "a castle");
  const order = async (q) =>
    (await get(ctx, `/api/art-studio/images?${q}`)).json().items.map((i) => i.displayName);
  assert.deepEqual(
    await order(""),
    ["Bravo", "Alpha", "Charlie"],
    "no sort: the collection's own order",
  );
  assert.deepEqual(await order("sort=newest"), ["Alpha", "Charlie", "Bravo"]);
  assert.deepEqual(await order("sort=oldest"), ["Bravo", "Charlie", "Alpha"]);
  assert.deepEqual(await order("sort=path"), ["Alpha", "Bravo", "Charlie"]);
  assert.deepEqual(await order("from=2026-11-02&tz=UTC&sort=oldest"), ["Charlie", "Alpha"]);
  assert.deepEqual(await order("from=2026-11-02&to=2026-11-02&tz=UTC"), ["Charlie"]);
  assert.deepEqual(await order("text=dragon"), ["Alpha"], "search reads the prompt too");
  for (const q of ["sort=random", "from=11/02/2026"]) {
    const { r } = await get(ctx, `/api/art-studio/images?${q}`);
    assert.equal(r.statusCode, 400, q);
  }
});
