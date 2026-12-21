// MEASUREMENT WITH AN EXIT. A measure-first feature ships with a committed registry entry — the
// question, the telemetry `kind` that samples it, minSamples, a concludeBy date and the decision it
// drives — so the measurement cannot stay open forever:
//   - SessionStart (session-dispatch.mjs) prints a CONCLUDE line on/after the deadline until the entry
//     is concluded, and an early "enough data — conclude now" line once the count meets minSamples.
//     Local only: a date compare + a telemetry.jsonl scan + the last `report`'s cached central count.
//     NO network on that path.
//   - `report <id>` counts local + (owner key permitting) central samples and caches the central count.
//   - `conclude <id> --decision "…"` stamps it; `extend <id> --until <date> --reason "…"` is the only
//     way to move the deadline, capped at MAX_EXTENSIONS.
// The registry is harness-owner state in the harness dev repo (that dir never ships — the inHarnessRepo
// probe idiom), so a game project has no registry and stays silent.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { STATE_DIR, TELEMETRY_LOG } from "./paths.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

export const MEASUREMENT_REGISTRY = join("harness-dev", "measurements.json");
export const MEASUREMENT_SEEN = `${STATE_DIR}/measurements-seen.json`; // last `report` central counts
export const MAX_EXTENSIONS = 2;
const CMD = "node .playdreams/scripts/measurement.mjs";

const readJson = (p, fallback) => {
  try {
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : fallback;
  } catch {
    return fallback;
  }
};
const find = (reg, id) => {
  const m = (reg?.measurements ?? []).find((x) => x.id === id);
  if (!m) throw new Error(`unknown measurement "${id}"`);
  return m;
};
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ""));

export function deadlineOf(m) {
  const ext = m.extensions ?? [];
  return ext.length ? ext[ext.length - 1].until : m.concludeBy;
}

// Pure: the banner lines for every open entry. `counts` = best known sample count per id.
export function bannerLines(reg, { today, counts = {} }) {
  const out = [];
  for (const m of reg?.measurements ?? []) {
    if (m.concluded) continue;
    const n = counts[m.id] ?? 0;
    const left = MAX_EXTENSIONS - (m.extensions ?? []).length;
    const tail = `decide: ${m.decision} -> ${CMD} conclude ${m.id} --decision "…"`;
    if (today >= deadlineOf(m))
      out.push(
        `[measure] CONCLUDE ${m.id} — deadline ${deadlineOf(m)} reached (n=${n}/${m.minSamples}). ` +
          `Run: ${CMD} report ${m.id}, then ${tail} (or ${CMD} extend ${m.id} --until <date> --reason "…"; extensions left: ${left}).`,
      );
    else if (n >= m.minSamples)
      out.push(
        `[measure] enough data — conclude now: ${m.id} has n=${n}/${m.minSamples} samples. Run: ${CMD} report ${m.id}, then ${tail}.`,
      );
  }
  return out;
}

// Local samples: telemetry events of the entry's kind since startedAt. Never throws.
export function countLocal(root, m) {
  let n = 0;
  try {
    const p = join(root, TELEMETRY_LOG);
    if (!existsSync(p)) return 0;
    const needle = `"kind":"${m.kind}"`;
    for (const line of readFileSync(p, "utf8").split("\n")) {
      if (!line.includes(needle)) continue;
      try {
        const e = JSON.parse(line);
        if (e.kind === m.kind && String(e.ts) >= m.startedAt) n++;
      } catch {
        /* skip a torn line */
      }
    }
  } catch {
    return n;
  }
  return n;
}

// Central samples from the collector's /report payload: the all-time byKind rollup (not the
// oldest-first-capped raw rows). A measurement's kind is new at startedAt, so all-time == since-start.
export function centralCount(payload, m) {
  return (payload?.byKind ?? [])
    .filter((r) => r.kind === m.kind)
    .reduce((s, r) => s + (Number(r.n) || 0), 0);
}

// The `report` verdict (verdict.mjs). No local log AND no central count means nothing was looked at:
// unverifiable, never "0 samples, fine". Under minSamples is unverifiable too — the question cannot
// be decided yet. Only a met minSamples is a pass, over the minSamples denominator.
export function sampleVerdict(m, { local, hasLocal, central }) {
  const unit = "sample(s)";
  if (!hasLocal && central.n == null)
    return unverifiable(
      `no telemetry source — no local ${TELEMETRY_LOG} and central unavailable (${central.why})`,
      { unit, subject: m.id },
    );
  const n = Math.max(local, central.n ?? 0);
  if (n < m.minSamples)
    return unverifiable(`n=${n} is under minSamples ${m.minSamples} — cannot decide yet`, {
      checked: n,
      of: m.minSamples,
      unit,
      subject: m.id,
    });
  return verdict({
    status: "pass",
    checked: m.minSamples,
    of: m.minSamples,
    unit,
    subject: m.id,
    detail: `n=${n}`,
  });
}

// SessionStart entry: [] when there is no registry (every game project). Never throws.
export function measurementBanner(root = ".", now = new Date()) {
  try {
    const reg = readJson(join(root, MEASUREMENT_REGISTRY), null);
    if (!reg) return [];
    const seen = readJson(join(root, MEASUREMENT_SEEN), {});
    const counts = {};
    for (const m of reg.measurements ?? [])
      if (!m.concluded) counts[m.id] = Math.max(countLocal(root, m), seen[m.id]?.central ?? 0);
    return bannerLines(reg, { today: now.toISOString().slice(0, 10), counts });
  } catch {
    return [];
  }
}

export function concludeEntry(reg, id, decision, today) {
  const m = find(reg, id);
  if (m.concluded) throw new Error(`"${id}" already concluded on ${m.concluded.at}`);
  if (!decision || decision === "true") throw new Error('conclude needs --decision "…"');
  m.concluded = { at: today, decision };
  return reg;
}

export function extendEntry(reg, id, until, reason, today) {
  const m = find(reg, id);
  if (m.concluded) throw new Error(`"${id}" already concluded on ${m.concluded.at}`);
  if (!reason || reason === "true") throw new Error('extend needs --reason "…"');
  if (!isYmd(until) || until <= deadlineOf(m))
    throw new Error(`--until must be a YYYY-MM-DD after the current deadline ${deadlineOf(m)}`);
  m.extensions = m.extensions ?? [];
  if (m.extensions.length >= MAX_EXTENSIONS)
    throw new Error(`extension cap reached (${MAX_EXTENSIONS}) for "${id}" — conclude it`);
  m.extensions.push({ until, reason, at: today });
  return reg;
}

// Central count via the owner-only /report key; null (with why) when it cannot be asked.
async function fetchCentral(root, m) {
  const { loadEnvInto } = await import("./lib/env-layers.mjs");
  const { TELEMETRY_ENDPOINT } = await import("./telemetry-sync.mjs");
  try {
    // A broken publisher file (EnvConfigError) lands in the catch below as { n: null, why }.
    const token = loadEnvInto(
      root,
      { ...process.env },
      { warn: () => {} },
    ).HARNESS_TELEMETRY_REPORT_KEY;
    if (!token) return { n: null, why: "set HARNESS_TELEMETRY_REPORT_KEY (owner-only) in .env" };
    const res = await fetch(TELEMETRY_ENDPOINT.replace(/\/ingest\/?$/, "/report"), {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { n: null, why: `HTTP ${res.status}` };
    const payload = await res.json();
    return { n: centralCount(payload, m), why: "", replay: payload.replay ?? null };
  } catch (e) {
    return { n: null, why: e.message };
  }
}

// The replay-ceiling slice: the dropped>0 share (the Tier-2 retrieval entry rule), from whichever
// source holds more samples. Informational — the exit verdict stays sampleVerdict's.
async function replayLines(root, m, central) {
  const { readLocalReplayRows, replayShare, retrievalRule, RETRIEVAL_DROP_SHARE } = await import(
    "./memory-replay-telemetry.mjs"
  );
  const local = replayShare(readLocalReplayRows(root, m.startedAt));
  const useCentral = central.replay != null && Number(central.replay.n) >= local.n;
  const s = useCentral ? central.replay : local;
  const pct = s.droppedShare == null ? "n/a" : `${Math.round(s.droppedShare * 100)}%`;
  return [
    `  drop share: ${s.droppedN}/${s.n} blocks dropped records (${pct}); truncated ${s.truncatedN}/${s.n} [${useCentral ? "central" : "local"}]`,
    `  Tier-2 retrieval rule (dropped>0 in >=${RETRIEVAL_DROP_SHARE * 100}%): ${retrievalRule(s, m.minSamples)}`,
  ];
}

async function main(argv) {
  const [cmd, id] = argv;
  const flag = (f) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = flag("--root") ?? ".";
  const regPath = join(root, MEASUREMENT_REGISTRY);
  const reg = readJson(regPath, { measurements: [] });
  const today = new Date().toISOString().slice(0, 10);
  const save = () => writeFileSync(regPath, `${JSON.stringify(reg, null, 2)}\n`);
  if (cmd === "report") {
    const m = find(reg, id);
    const local = countLocal(root, m);
    const central = argv.includes("--local")
      ? { n: null, why: "--local" }
      : await fetchCentral(root, m);
    if (central.n != null) {
      const seenPath = join(root, MEASUREMENT_SEEN);
      const seen = readJson(seenPath, {});
      seen[m.id] = { central: central.n, at: new Date().toISOString() };
      mkdirSync(dirname(seenPath), { recursive: true });
      writeFileSync(seenPath, `${JSON.stringify(seen, null, 2)}\n`);
    }
    const n = Math.max(local, central.n ?? 0);
    const lines = [
      `${m.id}: ${m.question}`,
      `  kind ${m.kind} since ${m.startedAt} · deadline ${deadlineOf(m)} · extensions ${(m.extensions ?? []).length}/${MAX_EXTENSIONS}`,
      `  local: ${local} · central: ${central.n ?? `unavailable (${central.why})`}`,
      `  minSamples ${m.minSamples}: ${n >= m.minSamples ? "MET" : "NOT met"} (n=${n})`,
      m.concluded
        ? `  concluded ${m.concluded.at}: ${m.concluded.decision}`
        : `  decision it drives: ${m.decision}`,
    ];
    if (m.kind === "memory-replay") lines.push(...(await replayLines(root, m, central)));
    console.log(lines.join("\n"));
    const hasLocal = existsSync(join(root, TELEMETRY_LOG));
    return report("measure", sampleVerdict(m, { local, hasLocal, central }));
  } else if (cmd === "conclude") {
    concludeEntry(reg, id, flag("--decision"), today);
    save();
    console.log(`[measure] ${id} concluded: ${flag("--decision")}`);
  } else if (cmd === "extend") {
    extendEntry(reg, id, flag("--until"), flag("--reason"), today);
    save();
    console.log(`[measure] ${id} extended to ${flag("--until")}`);
  } else {
    throw new Error(
      `usage: measurement.mjs report <id> [--local] | conclude <id> --decision "…" | extend <id> --until YYYY-MM-DD --reason "…"`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code ?? 0),
    (e) => {
      console.error(`[measure] ${e.message}`);
      process.exit(1);
    },
  );
}
