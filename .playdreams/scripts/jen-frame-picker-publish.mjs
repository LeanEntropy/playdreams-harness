#!/usr/bin/env node
// jen-frame-picker-publish — publish a cleaned frame sequence as a Companion
// page a human scrubs to pick the loop IN/OUT (and, for an attack clip, the
// frame the action commits on), then read the answer back out of the reply inbox.
//
// This is the harness-native replacement for the upstream plugin's HTML player
// + copy/paste "result token": the Companion already IS the human<->AI surface
// with a structured reply channel, so the pick comes back as replies keyed by
// question id — nothing to paste, nothing to parse out of chat.
//
// Jen owns the `art-*` filename partition (see `_companion.md`), so the session
// id is `art-frame-picker[-<clip>]`. Mode is `playtest` because that is the ONE
// session mode whose renderer emits a `play` block (the embedded player) next to
// `questions` — see companion-sessions.mjs.
//
//   node jen-frame-picker-publish.mjs --frames <dir> --clip hunger_gibber \
//     --context "gibber loop -> enemies/hunger.tscn SpriteLoop" [--fps 12] [--attack] [--notify]
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readRepliesRaw } from "./decision-companion.mjs";
import { buildPickerHtml, framesToDataUris } from "./jen-frame-picker-html.mjs";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { COMPANION_DIR, JEN_DIR, repoRoot } from "./paths.mjs";
import { buildSite, notifyText } from "./render-companion-site.mjs";

export const HARNESS_ROOT = repoRoot(import.meta.url);
// Gitignored (`.playdreams/var/jen/companion/`): a picker page embeds every frame
// as base64 and must never be committed.
export const PICKER_SUBDIR = `${JEN_DIR}/companion/frame-picker`;

export function pickerPathFor(clipId, root = HARNESS_ROOT) {
  return path.join(root, PICKER_SUBDIR, `${clipId}.html`);
}

export function sessionIdFor(clipId) {
  return clipId ? `art-frame-picker-${clipId}` : "art-frame-picker";
}

// Project-relative, forward-slash — every companion asset ref is (companion-blocks assetUrl).
export function toProjectRelative(root, absPath) {
  return path.relative(root, absPath).split(path.sep).join("/");
}

// The questions. Structured, one number per question, so the reply inbox carries
// the pick as data (`ref` = the question id) instead of a token in free text.
export function pickerQuestions({ attack = false } = {}) {
  const q = [
    {
      id: "loop-in",
      q: "Loop IN frame (the number under the player when you pressed i)",
      kind: "text",
    },
    { id: "loop-out", q: "Loop OUT frame (the number when you pressed o)", kind: "text" },
    {
      id: "pingpong",
      q: "Play it as a ping-pong bounce instead of a wrap?",
      kind: "choice",
      options: ["no", "yes"],
    },
  ];
  if (attack)
    q.push({
      id: "event-frame",
      q: "Frame where the action commits (the object leaves the hand)",
      kind: "text",
    });
  return q;
}

export function buildPickerSession({
  clipId,
  playSrc,
  context,
  fps,
  attack,
  frameCount,
  width,
  height,
}) {
  return {
    id: sessionIdFor(clipId),
    mode: "playtest",
    agent: "jen",
    title: clipId ? `Frame picker — ${clipId}` : "Frame picker",
    question: "Where does this animation loop?",
    context: [
      `${frameCount} frames at ${fps} fps.`,
      "Mark IN/OUT in the player, then answer below. Frame numbers are 1-based and inclusive.",
      ...(context ? [context] : []),
    ],
    play: {
      src: playSrc,
      caption: clipId ? `${clipId} — scrub and mark the loop` : "scrub and mark the loop",
      ...(Number.isFinite(width) ? { width } : {}),
      ...(Number.isFinite(height) ? { height } : {}),
    },
    questions: pickerQuestions({ attack }),
    group: "frame-picker",
  };
}

export function writeSessionFile(root, session) {
  const dir = path.join(root, COMPANION_DIR, "sessions");
  mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `${session.id}.session.json`);
  writeFileSync(p, `${JSON.stringify(session, null, 2)}\n`);
  return p;
}

// Publish: build the player, write it, write the session. Returns the paths.
export function publishPicker({
  framesDir,
  clipId,
  root = HARNESS_ROOT,
  fps = 12,
  context,
  attack = false,
  width,
  height,
} = {}) {
  if (!framesDir) throw new Error("--frames is required");
  const paths = listFrames(framesDir);
  if (paths.length === 0) throw new Error(`no PNG frames in ${framesDir}`);
  const dataUris = framesToDataUris(paths.map((p) => ({ name: p, buffer: readFileSync(p) })));
  const html = buildPickerHtml({
    title: clipId ? `Frame picker — ${clipId}` : "Frame picker",
    context,
    fps,
    dataUris,
  });
  const htmlPath = pickerPathFor(clipId || "clip", root);
  mkdirSync(path.dirname(htmlPath), { recursive: true });
  writeFileSync(htmlPath, html);
  const session = buildPickerSession({
    clipId,
    playSrc: toProjectRelative(root, htmlPath),
    context,
    fps,
    attack,
    frameCount: paths.length,
    width,
    height,
  });
  const sessionPath = writeSessionFile(root, session);
  return { htmlPath, sessionPath, session, frameCount: paths.length };
}

// --- reading the pick back ---------------------------------------------------

const num = (s) => {
  const m = String(s ?? "").match(/-?\d+/);
  return m ? Number(m[0]) : null;
};

// Latest reply per question id for this session. `verdict` carries a choice
// answer, `comment` the typed text (see `_companion.md`), so read both.
export function readPick(sessionId, { root = HARNESS_ROOT, replies = null } = {}) {
  const rows = replies ?? readRepliesRaw(path.join(root, COMPANION_DIR, "replies.events"));
  const scope = `session:${sessionId}`;
  const latest = new Map();
  for (const r of rows) {
    if (r?.scope !== scope || !r.ref) continue;
    latest.set(r.ref, r);
  }
  const val = (ref) => {
    const r = latest.get(ref);
    if (!r) return null;
    const typed = String(r.comment ?? "").trim();
    return typed !== "" ? typed : String(r.verdict ?? "");
  };
  const inFrame = num(val("loop-in"));
  const outFrame = num(val("loop-out"));
  const ppRaw = String(val("pingpong") ?? "").toLowerCase();
  const eventFrame = num(val("event-frame"));
  return {
    answered: inFrame !== null && outFrame !== null,
    inFrame,
    outFrame,
    pingpong: /(^|\b)yes\b/.test(ppRaw),
    eventFrame,
  };
}

// --- CLI ---------------------------------------------------------------------

function parseArgv(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--attack" || a === "--notify") out[a.slice(2)] = true;
    else if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
  }
  return out;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const args = parseArgv(process.argv.slice(2));
  if (args.read) {
    console.log(JSON.stringify(readPick(args.read), null, 2));
  } else if (!args.frames) {
    console.error(
      'usage: node jen-frame-picker-publish.mjs --frames <dir> [--clip <id>] [--context "..."]\n' +
        "  [--fps 12] [--attack] [--width N] [--height N] [--notify] [--root <dir>]\n" +
        "  node jen-frame-picker-publish.mjs --read <sessionId>",
    );
    process.exit(1);
  } else {
    try {
      const root = args.root ? path.resolve(args.root) : HARNESS_ROOT;
      const r = publishPicker({
        framesDir: path.resolve(args.frames),
        clipId: args.clip,
        root,
        fps: args.fps ? Number(args.fps) : 12,
        context: args.context,
        attack: Boolean(args.attack),
        width: args.width ? Number(args.width) : undefined,
        height: args.height ? Number(args.height) : undefined,
      });
      const indexPath = buildSite(path.join(root, COMPANION_DIR));
      console.log(`[jen-frame-picker] player  -> ${r.htmlPath} (${r.frameCount} frames)`);
      console.log(`[jen-frame-picker] session -> ${r.sessionPath}`);
      console.log(indexPath);
      if (args.notify) {
        const { loadJenConfig } = await import("./jen-config.mjs");
        const { notify } = await import("./notify.mjs");
        const res = await notify({ text: notifyText(process.env) }, loadJenConfig("."));
        console.log(res.sent ? "[jen-frame-picker] notified" : "[jen-frame-picker] notify skipped");
      }
    } catch (e) {
      console.error(`[jen-frame-picker] ERROR: ${e.message}`);
      process.exit(1);
    }
  }
}
