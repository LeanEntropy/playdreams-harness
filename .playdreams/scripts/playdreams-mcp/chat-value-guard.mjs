// The known-value matcher at the chat sink (studio Keys plan G4). Every way into and out of the chat
// store passes it: accept (artist text carrying one of the owner's key values is REFUSED, never
// stored), reply and ask (text, question, options, nested fields redacted), and every read
// (chat_read, history, a thread page, get). sweepChatHistory runs the matcher once over what an
// older host already stored (transcript, message log, rotations, thread logs) and redacts in place.
// The matcher (lib/env-known-values.mjs) is the second line; values are kept out at the source.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createKnownValues } from "../lib/env-known-values.mjs";
import { fail } from "./chat-input.mjs";
import { studioPaths } from "./studio-paths.mjs";

export const KEY_VALUE_TEXT = "That is one of your keys. Put it on the Keys page.";
const SWEEP_MARKER = ".keys-swept-v1";

/** Throw KEY_VALUE (409) when `text` carries a known key value; the message never names it. */
export function refuseKeyValue(known, text) {
  if (known?.contains(text)) throw fail(409, "KEY_VALUE", KEY_VALUE_TEXT);
}

/** The store with the matcher on every way in and out; other members pass through unchanged. */
export function guardChatSink(store, known) {
  if (!known) return store;
  const out = Object.create(store);
  const wrap = (name, fn) => {
    if (typeof store[name] === "function") out[name] = fn;
  };
  out.guardText = (text) => refuseKeyValue(known, text);
  wrap("accept", (input) => {
    refuseKeyValue(known, input?.text);
    return store.accept(input);
  });
  wrap("reply", (linkId, input) => store.reply(linkId, known.redact(input ?? {})));
  wrap("send", (linkId, input) => {
    refuseKeyValue(known, input?.text);
    return store.send(linkId, input);
  });
  wrap("ask", (linkId, input) => store.ask(linkId, known.redact(input ?? {})));
  for (const name of ["read", "history", "threadHistory", "get"])
    wrap(name, (...args) => known.redact(store[name](...args)));
  return out;
}

function redactFile(path, known) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return false;
  }
  const lines = text.split("\n").map((line) => {
    if (!line.trim()) return line;
    try {
      return JSON.stringify(known.redact(JSON.parse(line)));
    } catch {
      return known.redact(line);
    }
  });
  const next = lines.join("\n");
  if (next === text) return false;
  const tmp = `${path}.${process.pid}.sweep.tmp`;
  writeFileSync(tmp, next);
  try {
    renameSync(tmp, path);
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
  return true;
}

const jsonl = (dir) => {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".jsonl"))
      .map((n) => join(dir, n));
  } catch {
    return [];
  }
};

/**
 * One-time: redact known values in the stored chat (studio root `root`), then drop a marker so it
 * never runs again. Before the store loads, so restored messages carry the redacted text.
 * -> { swept: boolean, changed: number }.
 */
export function sweepChatHistory(root, known) {
  const { chatDir } = studioPaths(root);
  const marker = join(chatDir, SWEEP_MARKER);
  if (!existsSync(chatDir) || existsSync(marker)) return { swept: false, changed: 0 };
  let changed = 0;
  for (const f of [...jsonl(chatDir), ...jsonl(join(chatDir, "threads"))])
    if (redactFile(f, known)) changed++;
  try {
    writeFileSync(marker, "");
  } catch {}
  return { swept: true, changed };
}

/** The host's chat guard: a matcher over the project env, the history swept once. */
export function prepareChatGuard({ studioRoot, envRoot, osEnv }) {
  const known = createKnownValues({ root: envRoot, osEnv: osEnv ?? process.env });
  try {
    sweepChatHistory(studioRoot, known);
  } catch {}
  return known;
}
