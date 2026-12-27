// Which commands take a folder, or a file made from one, off this computer. For local-copy.mjs, which
// refuses them when a .env goes along. Names only: no file is opened.
import { optValue, positional } from "../../scripts/lib/shell-cd.mjs";
import { leaf } from "../../scripts/lib/shell-write-args.mjs";

const HOSTS = /^(?:scp|sftp|ftp|nc|ncat|ssh|rclone|gsutil|wget)$/;
const WEB = /^(?:curl|iwr|irm|invoke-webrequest|invoke-restmethod)$/;
const CURL_SENDS = /^(?:-[a-zA-Z]*[TFd]|--(?:upload-file|form|form-string|data(?:-\w+)*|json)\b)/;
const PS_SENDS = /^-(?:inf|bod|form)/i;
const CODE = /^(?:python[\d.]*|py|node|bun|deno|ruby|perl|php)$/;
const CLOUD = /^(?:s3|gs|az|r2|https?):\/\//i;
const REMOTE_NAME = /^[\w.-]{2,}:/; // rclone's `remote:path`

const sub = (ops) =>
  ops
    .filter((v) => !v.startsWith("-"))
    .slice(0, 2)
    .join(" ");

/** Does this command send some file elsewhere? `names`: what the copy is called by now. */
export function sends(w, names) {
  const verb = leaf(w[0] ?? "");
  const ops = w.slice(1);
  if (HOSTS.test(verb)) return true;
  if (WEB.test(verb)) return ops.some((v) => CURL_SENDS.test(v) || PS_SENDS.test(v));
  if (verb === "aws") return ops.some((v) => CLOUD.test(v));
  if (verb === "gcloud" || verb === "az") return /^storage /.test(sub(ops));
  if (verb === "gh") return /^(?:release (?:create|upload)|gist create)$/.test(sub(ops));
  if (verb === "git") return ops.includes("push");
  // Inline code that names the copy may do anything with it.
  return CODE.test(verb) && names.some((n) => ops.some((v) => v.includes(n)));
}

/** A folder handed straight to an uploader, as { from: [paths], to }, or null. */
export function uploadOf(verb, ops) {
  const pos = positional(ops);
  const pair = (from, to) => (from && to ? { from: [from], to: "upload://" } : null);
  if (verb === "aws" && pos[0] === "s3" && /^(?:sync|cp|mv)$/.test(pos[1] ?? "")) {
    const whole = pos[1] === "sync" || ops.includes("--recursive");
    return whole && CLOUD.test(pos[3] ?? "") ? pair(pos[2], pos[3]) : null;
  }
  if (verb === "rclone" && /^(?:copy|sync|move)$/.test(pos[0] ?? ""))
    return REMOTE_NAME.test(pos[2] ?? "") ? pair(pos[1], pos[2]) : null;
  if (verb === "gsutil" || (verb === "gcloud" && pos[0] === "storage")) {
    const [act, from, to] = verb === "gcloud" ? pos.slice(1) : pos;
    return /^(?:cp|mv|rsync)$/.test(act ?? "") && CLOUD.test(to ?? "") ? pair(from, to) : null;
  }
  // Publishes the folder as a site, dot files included.
  const pages = ops.findIndex((v, i) => v === "pages" && /^(?:deploy|publish)$/.test(ops[i + 1]));
  if (
    /^(?:npx|wrangler|bunx|pnpm|yarn)$/.test(verb) &&
    pages >= 0 &&
    `${verb} ${ops}`.includes("wrangler")
  )
    return pair(positional(ops.slice(pages + 2))[0], "pages");
  // `netlify deploy --dir X`, also through npx.
  const at = [verb, ...ops].findIndex((v) => /^(?:netlify|netlify-cli|ntl)(?:@[\w.]+)?$/.test(v));
  if (at >= 0 && ops.slice(at).includes("deploy"))
    return pair(
      optValue(
        ops.flatMap((v) => v.split(/(?<=^--dir)=/)),
        ["--dir", "-d"],
      ) ?? "",
      "deploy",
    );
  return null;
}

/** What an sftp batch in this command puts (`put -r X`, after any `lcd`): [{ path, whole }]. */
export function sftpPuts(cmd) {
  const found = [];
  let at = "";
  const step =
    /(?:^|[\n"';|]|\\n)[ \t]*[-@]*(lcd|m?put|reput)[ \t]+((?:-\w+[ \t]+)*)(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"';|&<>\\]+))/g;
  for (const m of cmd.matchAll(step)) {
    const path = m[3] ?? m[4] ?? m[5];
    const full = /^(?:\/|[A-Za-z]:)/.test(path) || !at ? path : `${at}/${path}`;
    if (m[1] === "lcd") at = full;
    else found.push({ path: full, whole: /[rR]/.test(m[2]) });
  }
  return found;
}

/** `git add -f DIR`, which takes files the project ignores, as { from: [paths] }; or null. */
export function forcedAdd(verb, ops) {
  const at = ops.indexOf("add");
  if (verb !== "git" || at < 0) return null;
  const rest = ops.slice(at + 1);
  if (!rest.some((v) => /^(?:-[a-zA-Z]*f[a-zA-Z]*|--force)$/.test(v))) return null;
  const from = positional(rest);
  return { from: from.length ? from : ["."] };
}

/** PowerShell's Compress-Archive or `7z a` as { from, to }, or null. */
export function compressOf(verb, ops) {
  if (/^7z[ar]?$/.test(verb)) {
    const [act, to, ...from] = ops.filter((v) => !v.startsWith("-"));
    if (act !== "a" || !to || ops.some((v) => /^-x/.test(v))) return null; // -x leaves names out
    return { from: from.length ? from : ["."], to: ops.includes("-so") ? null : to };
  }
  if (verb !== "compress-archive") return null;
  const pos = ops.filter((v, i) => !v.startsWith("-") && !/^-(?!u|f)/i.test(ops[i - 1] ?? ""));
  const from = optValue(ops, ["-path", "-literalpath"]) ?? pos.shift();
  return { from: [from ?? ""], to: optValue(ops, ["-destinationpath"]) ?? pos[0] ?? "" };
}

const SHOWS =
  /^(?:cat|tac|nl|head|tail|strings|od|xxd|hexdump|base64|zcat|gunzip|gzip|gc|get-content|type|less|more)$/;
/** Does this command print a file of that name, or unpack it onto the screen? */
export function shows(w, names) {
  const verb = leaf(w[0] ?? "");
  const ops = w.slice(1);
  if (!names.some((n) => ops.some((v) => v.split(/[\\/@=:]/).includes(n)))) return false;
  if (verb === "tar")
    return ops.some(
      (v, i) => /^(?:-?[A-Za-z]*O[A-Za-z]*|--to-stdout)$/.test(v) && (v[0] === "-" || !i),
    );
  if (verb === "unzip") return ops.some((v) => /^-[a-z]*[pc]/.test(v));
  if (verb === "gzip" || verb === "gunzip") return ops.some((v) => /^-[a-z]*c/.test(v));
  return SHOWS.test(verb);
}
