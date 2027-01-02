import "./lib/script-run.mjs";
// gdk-reference-screens — list a genre's pd-gdk reference screens and, with --fetch, pull each image
// into the local cache through gdk-screen.mjs, so Jen opens real pixels before writing a pattern
// spec (the visuals-first research rule). Also seeds a pattern spec from a pd-gdk flow screen.
//
//   node .playdreams/scripts/gdk-reference-screens.mjs <saved result> [--flows <saved>] [--fetch] [--root <dir>] [--json]
//   node .playdreams/scripts/gdk-reference-screens.mjs --flows <saved gdk_get_screen_flows result> --seed <screen-id>
//
// <saved result>: a saved gdk_list_reference_screens answer (tagged), or, where that tool is not
// served yet, saved gdk_get_genre_details text (its "## Reference screens" section, untagged).
// --flows: a saved gdk_get_screen_flows answer; it tags genre-details screens by URL and is the
// source for --seed. Both are read through lib/gdk-screen-flows.mjs, so a missing tool or a
// not-authored genre is "absent", never an error.
// Each screen: { n, id: "gdk:<genre>#<n>", title, kind, variant, url, bullets[], path, tags }, where
// tags is { screen_type, flow, elements } or null, and path is the cached absolute path (--fetch).
// --json prints { flows: <reader status>, screens }. --seed prints a pattern-spec seed for
// .playdreams/var/jen/ui-patterns/<screen>.json; pattern-check fails it until Jen completes it.
// Exit 0: listed (and fetched), or seeded. Exit 1: a fetch failed. Exit 2: no reference screens,
// no PD key for --fetch, or nothing to seed from (unverifiable). Exit 3: an input file is absent.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { runCli as fetchScreen } from "./gdk-screen.mjs";
import { readReferenceScreens, readScreenFlows, seedPatternSpec } from "./lib/gdk-screen-flows.mjs";
import { EXIT, MARK } from "./verdict.mjs";

const HEAD_RE = /^\*\*(\d+)\.\s+(.+?)\*\*\s*·\s*(.+)$/;
const IMG_RE =
  /^!\[[^\]]*\]\(<?(https:\/\/[^\s)>]+\/screens\/v\/[^/\s]+\/([^\s)>]+)-(\d+)\.webp)>?\)/;
const PATH_RE = /^(.+)-(\d+)\.webp$/;

/** The `## Reference screens` section of one genre entry -> screens[] (empty when absent). */
export function parseReferenceScreens(md) {
  const text = String(md ?? "").replace(/\r\n/g, "\n");
  const start = text.search(/^## Reference screens\s*$/m);
  if (start < 0) return [];
  const rest = text.slice(start).split("\n").slice(1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  const lines = end >= 0 ? rest.slice(0, end) : rest;
  const screens = [];
  let cur = null;
  for (const raw of lines) {
    const l = raw.trim();
    const head = HEAD_RE.exec(l);
    if (head) {
      const [kind, ...more] = head[3].split("·").map((s) => s.trim());
      const variant =
        more
          .find((s) => s.startsWith("variant:"))
          ?.slice(8)
          .trim() ?? null;
      cur = { n: Number(head[1]), title: head[2].replace(/\*/g, "").trim(), kind, variant };
      cur.url = null;
      cur.genre = null;
      cur.bullets = [];
      screens.push(cur);
      continue;
    }
    if (!cur) continue;
    const img = IMG_RE.exec(l);
    if (img && !cur.url) {
      cur.url = img[1];
      cur.genre = img[2];
    } else if (l.startsWith("- ")) cur.bullets.push(l.slice(2).trim());
  }
  return screens
    .filter((s) => s.url)
    .map((s) => ({
      n: s.n,
      id: `gdk:${s.genre}#${s.n}`,
      title: s.title,
      kind: s.kind,
      variant: s.variant,
      url: s.url,
      bullets: s.bullets,
      path: null,
      tags: null,
    }));
}

/** gdk_list_reference_screens results (via readReferenceScreens) -> the same screen records. */
export function fromListed(listed) {
  if (listed.status !== "ok") return [];
  return listed.screens
    .map((s) => ({ s, m: PATH_RE.exec(s.path) }))
    .filter(({ m }) => m)
    .map(({ s, m }) => ({
      n: Number(m[2]),
      id: `gdk:${m[1]}#${m[2]}`,
      title: [s.game, s.developer && `(${s.developer})`].filter(Boolean).join(" "),
      kind: s.kind,
      variant: s.variant,
      url: s.url,
      bullets: [],
      path: null,
      tags: { screen_type: s.screen_type, flow: s.flow, elements: s.elements },
    }));
}

/** Tag untagged screens from a get_screen_flows answer's reference_screens, matched by URL. */
export function withFlows(screens, flows) {
  if (flows.status !== "ok") return screens;
  const byUrl = new Map(flows.referenceScreens.map((r) => [r.url, r]));
  return screens.map((s) => {
    const r = s.tags ? null : byUrl.get(s.url);
    return r
      ? { ...s, tags: { screen_type: r.screen_type ?? null, flow: r.flow ?? null, elements: [] } }
      : s;
  });
}

function parseArgs(argv) {
  const out = { file: null, flows: null, seed: null, fetch: false, json: false, root: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--fetch") out.fetch = true;
    else if (argv[i] === "--json") out.json = true;
    else if (argv[i] === "--root") out.root = argv[++i] ?? null;
    else if (argv[i] === "--flows") out.flows = argv[++i] ?? null;
    else if (argv[i] === "--seed") out.seed = argv[++i] ?? null;
    else if (!out.file) out.file = argv[i];
  }
  return out;
}

export async function main(argv, { log = console.log, fetchFn = fetch, env = process.env } = {}) {
  const a = parseArgs(argv);
  if (!a.file && !a.seed) {
    log(
      "usage: gdk-reference-screens.mjs <saved result> [--flows <saved>] [--fetch] [--root <dir>] [--json] | --flows <saved> --seed <screen-id>",
    );
    return EXIT.unverifiable;
  }
  const missing = [a.file, a.flows].filter((p) => p && !existsSync(p));
  if (missing.length) {
    log(`${MARK.absent} input not found: ${missing.join(", ")}`);
    return EXIT.absent;
  }
  const flows = a.flows
    ? readScreenFlows(readFileSync(a.flows, "utf8"))
    : { status: "absent", reason: "no --flows given" };
  if (a.seed) {
    const r = seedPatternSpec(flows, a.seed);
    if (r.why) {
      log(`${MARK.unverifiable} cannot seed "${a.seed}": ${r.why}`);
      return EXIT.unverifiable;
    }
    log(JSON.stringify(r.seed, null, 2));
    return EXIT.pass;
  }
  const text = readFileSync(a.file, "utf8");
  const md = parseReferenceScreens(text);
  let screens = withFlows(md.length ? md : fromListed(readReferenceScreens(text)), flows);
  if (!screens.length) {
    log(
      `${MARK.unverifiable} no reference screens in ${a.file} — study competitors instead (_competitor-study.md)`,
    );
    return EXIT.unverifiable;
  }
  let worst = EXIT.pass;
  if (a.fetch) {
    const root = resolve(a.root ?? ".");
    const out = [];
    for (const s of screens) {
      const printed = [];
      const why = [];
      const code = await fetchScreen({
        argv: [s.url, "--root", root],
        root,
        env,
        fetchFn,
        stdout: { write: (t) => printed.push(t) },
        stderr: { write: (t) => why.push(t) },
      });
      if (code !== EXIT.pass) worst = Math.max(worst, code);
      const path = code === EXIT.pass ? printed.join("").trim() : null;
      out.push({ ...s, path, error: why.join("").trim() || null });
    }
    screens = out;
  }
  if (a.json) log(JSON.stringify({ flows: flows.status, screens }, null, 2));
  else
    for (const s of screens)
      log(
        `${s.id}  ${s.kind}${s.variant ? ` (${s.variant})` : ""}${s.tags?.screen_type ? ` [${s.tags.screen_type}]` : ""}  ${s.title}  ${s.path ?? s.url}`,
      );
  return worst;
}

if (isEntrypoint(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
