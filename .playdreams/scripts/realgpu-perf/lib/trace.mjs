// Presented-frame timing from a CDP trace (PipelineReporter events), kept separate from rAF timing.
// The page marks the measured window with console.timeStamp("perfsync:<performance.now()>").
// If the trace is unusable the result says so with reasons; it is never replaced by rAF numbers.

export const CATEGORIES = [
  "benchmark",
  "cc",
  "graphics.pipeline",
  "devtools.timeline",
  "disabled-by-default-devtools.timeline.frame",
  "toplevel",
  "blink.user_timing",
];

export async function startTrace(cdp) {
  await cdp.send("Tracing.start", {
    transferMode: "ReturnAsStream",
    streamFormat: "json",
    streamCompression: "none",
    traceConfig: {
      recordMode: "recordAsMuchAsPossible",
      traceBufferSizeInKb: 200 * 1024,
      includedCategories: CATEGORIES,
    },
  });
}

export async function stopTrace(cdp) {
  const done = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve));
  await cdp.send("Tracing.end");
  const info = await done;
  let text = "";
  for (;;) {
    const c = await cdp.send("IO.read", { handle: info.stream });
    text += c.data;
    if (c.eof) break;
  }
  await cdp.send("IO.close", { handle: info.stream });
  const parsed = JSON.parse(text);
  return { events: parsed.traceEvents ?? parsed ?? [], dataLoss: !!info.dataLossOccurred };
}

const PRESENTED = new Set(["STATE_PRESENTED_ALL", "STATE_PRESENTED_PARTIAL"]);

function mergeClose(times, tol = 0.5) {
  const out = [];
  for (const t of [...times].sort((a, b) => a - b))
    if (!out.length || t - out[out.length - 1] > tol) out.push(t);
  return out;
}

/**
 * Parse presented frame end times (performance.now timebase) inside the perfsync window.
 * Returns { usable, reasons[], presented[], dropped[], intervals[] }.
 */
export function parsePresented(events, { dataLoss = false, renderedFrames = 0 } = {}) {
  const reasons = [];
  if (dataLoss) reasons.push("data-loss");
  const syncs = events
    .filter(
      (e) =>
        e.name === "TimeStamp" &&
        typeof e.args?.data?.message === "string" &&
        e.args.data.message.startsWith("perfsync:"),
    )
    .map((e) => ({ pid: e.pid, ts: e.ts / 1000, ms: Number(e.args.data.message.slice(9)) }))
    .sort((a, b) => a.ts - b.ts);
  if (syncs.length < 2)
    return {
      usable: false,
      reasons: [...reasons, "sync-missing"],
      presented: [],
      dropped: [],
      intervals: [],
    };
  const a = syncs[0];
  const b = syncs[syncs.length - 1];
  const o1 = a.ts - a.ms;
  const o2 = b.ts - b.ms;
  if (Math.abs(o1 - o2) > 1.0) reasons.push("sync-disagree");
  const offset = (o1 + o2) / 2;
  const begins = new Map();
  const pEnds = [];
  const dEnds = [];
  for (const e of events) {
    if (e.name !== "PipelineReporter" || e.pid !== a.pid) continue;
    const key = `${e.cat}|${e.id2?.local ?? e.id}`;
    if (e.ph === "b") begins.set(key, e);
    else if (e.ph === "e") {
      const bg = begins.get(key);
      if (!bg) continue;
      begins.delete(key);
      const st = bg.args?.frame_reporter?.state ?? bg.args?.chrome_frame_reporter?.state;
      const t = e.ts / 1000 - offset;
      if (PRESENTED.has(st)) pEnds.push(t);
      else if (st === "STATE_DROPPED") dEnds.push(t);
    }
  }
  const inWin = (t) => t >= a.ms && t <= b.ms;
  const presented = mergeClose(pEnds).filter(inWin);
  const dropped = mergeClose(dEnds).filter(inWin);
  if (presented.length <= 2) reasons.push("too-few-presented");
  if (renderedFrames > 0 && presented.length > 2) {
    const ratio = (presented.length + dropped.length) / renderedFrames;
    if (ratio < 0.8 || ratio > 1.2) reasons.push(`frame-ratio-${ratio.toFixed(2)}`);
  }
  const intervals = presented.slice(1).map((t, i) => Math.round((t - presented[i]) * 1000) / 1000);
  return { usable: reasons.length === 0, reasons, presented, dropped, intervals };
}
