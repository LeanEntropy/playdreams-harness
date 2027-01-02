// Where an archive on standard output ends up. Without a local file to receive it, it is printed into
// the agent's transcript, .env and all (owner's rule: printing a .env stays refused). Pure, no fs.
import { posix } from "node:path";
import { optValue, positional } from "../../scripts/lib/shell-cd.mjs";
import { leaf, optValues } from "../../scripts/lib/shell-write-args.mjs";

const SCREEN = /^(?:-|\/dev\/(?:stdout|stderr|tty|fd\/\d+)|\/proc\/[^/]+\/fd\/\d+)$/;
/** The archive name, or null when it is standard output (`/dev//stdout` and `/proc/$$/fd/1` are too). */
export const fileOrNull = (v) => (!v || SCREEN.test(posix.normalize(v)) ? null : v);
/** `/dev/stdout` and the like, by name. */
export const isScreen = (v) => String(v).startsWith("/") && fileOrNull(v) === null;
// bash opens a connection for these names, so writing to one is an upload.
const NET = /^\/dev\/(?:tcp|udp)\//;
const STEP = "(?:\\/+\\.|\\/+[\\w.-]+\\/+\\.\\.)*\\/+"; // `/`, `//`, `/./`, `/x/../`
const NET_NAME = `["']?${STEP}dev${STEP}(?:tcp|udp)\\/[^\\s;&|()]+`;
const TO_NET = new RegExp(`(?:&|\\d)?>[>|&]?\\s*${NET_NAME}`, "g");
const TEE_NET = new RegExp(`\\b(tee\\b[^;&|\\n]*?)\\s${NET_NAME}`, "g");

/** Spellings segments() does not carry over: stderr files, `|&`, a target named by `$(…)`, and the
 * group a pipe feeds (`| (cd /tmp && tar xf -)`). A network name reads as a pipe into `nc`. */
export const plainPipes = (cmd) =>
  String(cmd)
    .replace(TO_NET, "| nc net")
    .replace(TEE_NET, "$1 | nc net")
    .replace(/(^|\s)2>>?\s*[^\s;&|()]+/g, "$1")
    .replace(/\|&/g, "|")
    .replace(/>\s*"?\$\([^()]*\)/g, (m) => (m.includes('"') ? '> "COPY' : "> COPY"))
    .replace(/\|\s*[({]\s*(?:cd\s+[^\s;&|()]+\s*(?:&&|;)\s*)?/g, "| ");

/** Where a named archive goes: its name, null for the screen, or the network. */
const archiveTo = (v) => (NET.test(posix.normalize(v ?? "")) ? "upload://" : fileOrNull(v));

/** `tar` / `zip` writing an archive as { from, to, flat }, `to` null for standard output; or null. */
export function archiveOf(verb, ops) {
  const pos = positional(ops);
  const short = ops.filter((v) => /^-[A-Za-z]+$/.test(v));
  if (verb === "zip") {
    if (pos.length < 2) return null;
    // Without -r a folder is not entered: only files named outright go in.
    return { from: pos.slice(1), to: archiveTo(pos[0]), flat: !/r/.test(short.join("")) };
  }
  const old = /^[A-Za-z]+$/.test(ops[0] ?? "") ? ops[0] : ""; // `tar czf x .`: no dash
  const creates = old.includes("c") || short.some((v) => v.includes("c"));
  if (verb !== "tar" || !(creates || ops.includes("--create"))) return null;
  const named = old.includes("f") ? ops[1] : optValues(ops, "f", /^--file$/, "CTXbK")[0];
  const from = positional(ops.slice(old ? 1 : 0)).filter((v) => v !== named);
  return { from, to: archiveTo(named), flat: false };
}

/** The folder a tar starts from (`-C dir`), else ".". */
export const tarFolder = (ops) =>
  ops[ops.indexOf("-C") + 1 || ops.length] ??
  optValue(ops, ["--directory"]) ??
  ops.find((v) => v.startsWith("--directory="))?.slice(12) ??
  ".";

const DIGESTS = /^(?:wc|cksum|md5sum|sha\d+sum|shasum|b2sum|out-null)$/; // print no content
const WRITES_FILES = /^(?:split|csplit|sponge|out-file|set-content)$/;
const OUTPUT_OPTION = /^(?:gpg2?|age|zstd|brotli|openssl|base64)$/;

/** Does the last command of the pipe keep what it reads off the screen? */
function keeps(w) {
  const verb = leaf(w[0] ?? "");
  const ops = w.slice(1);
  if (ops.some((v) => /^--fil/.test(v))) return false; // split --filter runs a command on each part
  if (DIGESTS.test(verb) || WRITES_FILES.test(verb)) return true;
  if (verb === "dd") return ops.some((v) => v.startsWith("of=") && fileOrNull(v.slice(3)));
  if (verb === "tar") {
    const mode = ops.filter((v, i) => /^-[A-Za-z]+$/.test(v) || (!i && /^[A-Za-z]+$/.test(v)));
    const out = mode.join("").includes("O") || ops.some((v) => /^--to-(?:stdout|command)/.test(v));
    return !out && (/[xt]/.test(mode.join("")) || ops.some((v) => /^--(?:extract|list)$/.test(v)));
  }
  if (!OUTPUT_OPTION.test(verb)) return false;
  if (verb === "openssl") return Boolean(fileOrNull(optValue(ops, ["-out"])));
  return Boolean(fileOrNull(optValues(ops, "o", /^--output$/, "ruR")[0]));
}

const teesToScreen = ({ w }) =>
  leaf(w[0] ?? "") === "tee" && w.slice(1).some((v) => v.startsWith("/") && !fileOrNull(v));

/** `stages`: the archiver and what it is piped into, each { w, redirs }; a closed group has no `w`. */
export const received = (stages) =>
  !stages.some(teesToScreen) &&
  (stages.some((s) => s.redirs.some(fileOrNull)) ||
    keeps(stages.filter((s) => s.w.length).at(-1)?.w ?? []));
