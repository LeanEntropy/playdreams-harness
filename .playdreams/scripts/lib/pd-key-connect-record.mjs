// The connect sign-in's pending record (pd-key.json.pending, owner-only), split out of
// lib/pd-key-connect.mjs (which re-exports readConnect and dropConnect): read it, write it, check a
// grant still owns it, drop it. Every read-check-replace runs under the key-file lock (the caller's).
import { rmSync } from "node:fs";
import { isPdKey, pendingPath, readKeyFile, writeKeyFile } from "./pd-key-file.mjs";
import { closeListener } from "./pd-key-loopback.mjs";

/** The connect sign-in in progress (pending file with a new device key), or null. */
export function readConnect(keyFile) {
  const p = readKeyFile(pendingPath(keyFile));
  return p?.flow === "connect" && isPdKey(p.new_key) ? p : null;
}

export const writeConnect = (keyFile, p, run) => writeKeyFile(pendingPath(keyFile), p, { run });

/** The record while it is still this grant's (same key, and same device code once it has one). */
export const owned = (keyFile, own) => {
  const c = readConnect(keyFile);
  if (!c || c.new_key !== own.new_key) return null;
  return own.device_code && c.device_code !== own.device_code ? null : c;
};

/** Drops the connect record (only `newKey`'s, when given). Sync: call it under the lock. */
export function dropConnect(keyFile, newKey) {
  const cur = readConnect(keyFile);
  if (newKey && cur?.new_key !== newKey) return;
  closeListener(keyFile);
  if (cur) rmSync(pendingPath(keyFile), { force: true });
}
