// The folder an unpack or a download fills: `unzip -d DIR`, `tar x -C DIR`, `gh release download -D
// DIR`, `curl -O --output-dir DIR`, `git clone URL DIR`. The files it writes are not in the command, so
// the guards judge the folder, as for `cp -r` (treeHits). For shell-write-targets.mjs. Pure, no fs.
import { positional } from "./shell-cd.mjs";
import { xargsCommand } from "./shell-readers.mjs";
import { leaf, optValues } from "./shell-write-args.mjs";

const HERE = ["."];
const first = (list, other = HERE) => (list.length ? list : other);

function tar(ops) {
  const old = /^[A-Za-z]+$/.test(ops[0] ?? "") ? ops[0] : ""; // `tar xzf x -C dir`: no dash
  const short = ops
    .filter((v) => /^-[A-Za-z]/.test(v))
    .map((v) => v.slice(1).split(/[CfTXbKI]/)[0]);
  const long = ops.some((v) => /^--(?:ext|get)/.test(v));
  if (!long && ![old, ...short].some((v) => v.includes("x"))) return [];
  return first(optValues(ops, "C", /^--(?:dir\w*|cd|one-top-level)$/, "fTXbKI"));
}

const NO_FILES = /^-[a-zA-Z]*[lptvZcz]/; // unzip: lists, tests or prints
function unzip(ops) {
  const dir = optValues(ops, "d", /^--$/, "P");
  if (dir.length) return dir;
  return ops.some((v) => NO_FILES.test(v)) ? [] : HERE;
}

function sevenZip(ops) {
  if (!/^[xe]$/.test(positional(ops)[0] ?? "")) return [];
  return first(ops.filter((v) => /^-o./.test(v)).map((v) => v.slice(2)));
}

function gh(ops) {
  const words = positional(ops);
  const at = words.findIndex((v) => /^(?:release|run|repo)$/.test(v));
  const [noun, act, , dir] = words.slice(Math.max(at, 0));
  if (noun === "repo") return act === "clone" && dir ? [dir] : [];
  if (act !== "download") return [];
  const file = optValues(ops, "O", /^--output$/, "RpnAD");
  return file.length ? file : first(optValues(ops, "D", /^--dir$/, "RpnAO"));
}

function curl(ops) {
  const named = ops.some((v) => /^(?:--remote-name(?:-all)?|-[a-zA-Z#]*O[a-zA-Z#]*)$/.test(v));
  const dir = optValues(ops, "", /^--output-dir$/, "");
  return named ? first(dir) : dir;
}

function wget(ops) {
  if (ops.some((v) => /^-[a-zA-Z]*O|^--(?:output-document|spider)/.test(v))) return [];
  return first(optValues(ops, "P", /^--directory-prefix$/, "oaeitTwQUAR"));
}

function expandArchive(ops) {
  const at = ops.findIndex((v) => /^-d/i.test(v));
  if (at >= 0) return [/[:=](.+)$/.exec(ops[at])?.[1] ?? ops[at + 1] ?? ""];
  const named = ops.some((v) => /^-(?:p|l)/i.test(v));
  return positional(ops).slice(named ? 2 : 1, named ? 3 : 2); // without one: a new folder
}

const CLONE_VALUE =
  /^(?:-[bocuj]|--(?:branch|origin|config|depth|jobs|reference|template|upload-pack|filter|separate-git-dir))$/;

/** `aws s3 sync SRC DIR`, `rclone copy SRC DIR`, `docker cp SRC DIR`: the last word. */
const lastOf = (ops, re) => (re.test(positional(ops).join(" ")) ? positional(ops).slice(-1) : []);

/** The command find -exec or xargs runs for each name: a copy fills its last word, or `-t DIR`. */
function perName([verb = "", ...ops]) {
  const name = leaf(verb);
  if (!/^(?:cp|mv|install|rsync)$/.test(name)) return unpackTargets(name, ops);
  const dir = optValues(ops, "t", /^--target-directory$/, "Sgmo");
  return dir.length
    ? dir
    : positional(ops)
        .slice(-1)
        .filter((v) => v !== "{}");
}
const outFile = (ops) => {
  const at = ops.findIndex((v) => /^-outf/i.test(v));
  return at >= 0 ? [/[:=](.+)$/.exec(ops[at])?.[1] ?? ops[at + 1] ?? ""] : [];
};

const BY_VERB = {
  tar,
  bsdtar: tar,
  gtar: tar,
  unzip,
  gh,
  curl,
  wget,
  "7z": sevenZip,
  "7za": sevenZip,
  "7zr": sevenZip,
  "7zz": sevenZip,
  unrar: (ops) =>
    /^[xe]$/.test(ops[0] ?? "") ? first(positional(ops).slice(2), HERE).slice(-1) : [],
  "expand-archive": expandArchive,
  git: (ops) => {
    const at = ops.indexOf("clone");
    const words = positional(
      ops.slice(at + 1).filter((_v, i, a) => !CLONE_VALUE.test(a[i - 1] ?? "")),
    );
    return at >= 0 && words.length > 1 ? words.slice(-1) : [];
  },
  find: (ops) => {
    const at = ops.findIndex((v) => /^-(?:exec|ok)(?:dir)?$/.test(v));
    return at < 0 ? [] : perName(ops.slice(at + 1).filter((v) => !/^[;+\\]+$/.test(v)));
  },
  xargs: (ops) => perName(xargsCommand(ops) ?? []),
  "invoke-webrequest": outFile,
  iwr: outFile,
  "invoke-restmethod": outFile,
  irm: outFile,
  "start-bitstransfer": (ops) => {
    const at = ops.findIndex((v) => /^-dest/i.test(v));
    return at >= 0 ? [ops[at + 1] ?? ""] : positional(ops).slice(1, 2);
  },
  jar: (ops) =>
    /^-{0,2}(?:ex|[a-z]*x)/.test(ops[0] ?? "") ? first(optValues(ops, "C", /^--dir$/, "f")) : [],
  cpio: (ops) =>
    ops.some((v) => /^-[a-z]*i|^--extract$/.test(v))
      ? first(optValues(ops, "D", /^--directory$/, "FHIEC"))
      : [],
  aria2c: (ops) => first(optValues(ops, "d", /^--dir$/, "oxsjikl")),
  npx: (ops) => lastOf(ops, /^(?:degit|giget|tiged) \S+ /),
  aws: (ops) => lastOf(ops.slice(0, positionalEnd(ops)), /^s3 (?:sync|cp|mv) /),
  gsutil: (ops) => lastOf(ops, /^(?:cp|rsync|mv) /),
  rclone: (ops) => lastOf(ops, /^(?:copy|sync|move) /),
  // `sftp host:/x DIR`; a host alone starts a session.
  sftp: (ops) => (/:/.test(positional(ops).at(-2) ?? "") ? positional(ops).slice(-1) : []),
  docker: (ops) => lastOf(ops, /^(?:container )?cp /),
  podman: (ops) => lastOf(ops, /^cp /),
};
// aws: options with values may follow the two paths.
const positionalEnd = (ops) => {
  let n = 0;
  const end = ops.findIndex((v) => !v.startsWith("-") && ++n === 4);
  return end < 0 ? ops.length : end + 1;
};

/** `python -m zipfile -e x.zip DIR`, also tarfile. */
function python(ops) {
  const at = ops.indexOf("-m");
  if (at < 0 || !/^(?:zipfile|tarfile)$/.test(ops[at + 1] ?? "")) return [];
  const args = ops.slice(at + 2);
  if (!args.some((v) => /^(?:-e|--extract)$/.test(v))) return [];
  return first(positional(args).slice(1), HERE);
}

/** The folders `name ops` fills with files it does not name; [] when it is no unpack or download. */
export function unpackTargets(name, ops) {
  if (/^(?:python[\d.]*|py)$/.test(name)) return python(ops);
  return Object.hasOwn(BY_VERB, name) ? BY_VERB[name](ops).filter(Boolean) : [];
}

/** The folder of each .NET `ExtractToDirectory(archive, dir)` call. */
export const dotnetUnpacks = (cmd) =>
  [...String(cmd).matchAll(/ExtractToDirectory\(([^)]*)\)/gi)]
    .map((m) =>
      m[1]
        .split(",")[1]
        ?.trim()
        .replace(/^["']|["']$/g, ""),
    )
    .filter(Boolean);
