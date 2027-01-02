// How a finished clip lands on disk, and what a failed answer or download says about the job. The
// network is a fake.
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { jsonResponse, wanCtx } from "./lib/wan-net-fixtures.mjs";
import { MAX_CLIP_BYTES, probeClip, streamToFile } from "./video-providers/download.mjs";
import * as wan from "./video-providers/wan.mjs";
import * as dashscope from "./video-providers/wan-dashscope.mjs";

test("DashScope's UNKNOWN and an expired download address count as gone", async () => {
  const ctx = (status, body) => ({ apiKey: "k", fetch: async () => jsonResponse(status, body) });
  const r = await dashscope.poll("task-1", ctx(200, { output: { task_status: "UNKNOWN" } }));
  assert.deepEqual([r.state, r.gone], ["unknown", true]);
  const gone = async (url) => {
    const made = String(url).endsWith("/status") || String(url).endsWith("/result");
    return made
      ? jsonResponse(200, {
          status: "completed",
          output: { video: "https://storage.example/a.mp4" },
        })
      : new Response("<Error>AccessDenied</Error>", { status: 403 });
  };
  const e = await wan.fetchResult("req-9", "nowhere.mp4", wanCtx(gone)).catch((x) => x);
  assert.match(e.gone, /copy of the video has expired/);
});

test("a download past the size limit, or cut off, leaves no file under the clip's name", async () => {
  const root = makeTempDir("clip-size-");
  const dest = join(root, "clip.mp4");
  const e = await streamToFile(new Response("x".repeat(50)), dest, 49).catch((x) => x);
  assert.deepEqual([e.code, typeof e.gone], ["CLIP_TOO_LARGE", "string"]);
  assert.ok(MAX_CLIP_BYTES <= 512 * 1024 * 1024);
  const cut = new ReadableStream({
    start: (c) => c.enqueue(Buffer.from("half")),
    pull: (c) => c.error(new Error("connection reset")),
  });
  await assert.rejects(streamToFile(new Response(cut), dest), /reset/);
  assert.deepEqual(
    readdirSync(root).filter((f) => f.startsWith("clip")),
    [],
  );
  writeFileSync(dest, "not a video");
  const bad = (bin) => () => probeClip(dest, { ffprobeBin: bin });
  assert.throws(bad("no-such-ffprobe"), (x) => x.local && /not installed/.test(x.message));
  assert.throws(bad(process.execPath), (x) => x.local && /could not open/.test(x.message));
  writeFileSync(dest, "old");
  assert.equal((await streamToFile(new Response("new"), dest)).bytes, 3);
});
