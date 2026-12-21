// Seeded shot planning. Pure, deterministic, engine-agnostic.
// A seed's last two digits pick a stratum slot (01..N); the rest varies the shot inside the stratum.
// Planning depends on the CONFIG as well as the seed, so every captured frame also stores a full
// replay record (record.mjs): after a config or world change a seed alone no longer reproduces a frame.
import crypto from "node:crypto";

/** mulberry32: tiny, fast, good enough for sampling. Returns () => [0,1). */
export function mulberry32(seed) {
  let state = seed | 0;
  return function rand() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function totalSlots(cfg) {
  return cfg.strata.reduce((s, x) => s + (x.slots ?? 1), 0);
}

export function validateStrata(cfg) {
  const errs = [];
  if (!Array.isArray(cfg.strata) || !cfg.strata.length)
    errs.push("strata: at least one stratum is required");
  const n = totalSlots(cfg);
  if (n > 99) errs.push(`strata: ${n} slots; at most 99 (the seed's last two digits pick a slot)`);
  const ids = new Set();
  for (const s of cfg.strata ?? []) {
    if (!s.id) errs.push("stratum without id");
    if (ids.has(s.id)) errs.push(`duplicate stratum ${s.id}`);
    ids.add(s.id);
  }
  return errs;
}

export function stratumForSlot(cfg, slot) {
  let acc = 0;
  for (const s of cfg.strata) {
    acc += s.slots ?? 1;
    if (slot <= acc) return s;
  }
  return null;
}

const pick = (v, between) => (Array.isArray(v) ? between(v[0], v[1]) : v);

/**
 * Hour of day for a shot. Time strata are shuffled against slot (travel) order and weighted by the day
 * cycle: a share `nightShare` of shots fall in the night part. time: { dayStart, dayHours, nightShare, shuffle } | null.
 */
export function hourFor(seed, slotIndex, total, time, rand) {
  if (!time) return null;
  const shuffle = time.shuffle ?? 7;
  const phase = (((slotIndex * shuffle + Math.floor(seed / 100)) % total) + rand()) / total;
  const nightShare = time.nightShare ?? 0.25;
  const dayStart = time.dayStart ?? 6;
  const dayHours = time.dayHours ?? 12;
  const day = 1 - nightShare;
  const h =
    phase < day
      ? dayStart + (dayHours * phase) / day
      : dayStart + dayHours + ((24 - dayHours) * (phase - day)) / nightShare;
  return Math.round((h % 24) * 1000) / 1000;
}

/**
 * Plan one shot. Returns { id, seed, slot, stratum, hour, camera {yaw,pitch,distance}, candidates[{i,u[]}] }.
 * The game interprets candidate.u (numbers in [0,1)) when it resolves a REACHABLE pose through its own
 * movement rules; the sampler never teleports into a spot the player could not reach.
 */
export function planShot(seed, cfg) {
  if (!Number.isSafeInteger(seed) || seed < 0)
    throw new Error(`seed ${seed}: a non-negative integer is required`);
  const total = totalSlots(cfg);
  const slot = seed % 100;
  if (slot < 1 || slot > total)
    throw new Error(
      `seed ${seed}: last two digits must be 01..${String(total).padStart(2, "0")} (one per stratum slot)`,
    );
  const s = stratumForSlot(cfg, slot);
  const rand = mulberry32(seed);
  const between = (a, b) => a + rand() * (b - a);
  const hour = s.hours
    ? Math.round(pick(s.hours, between) * 1000) / 1000
    : hourFor(seed, slot - 1, total, cfg.time, rand);
  const cam = s.camera ?? {};
  const camera = {
    yaw: pick(cam.yaw ?? [-Math.PI, Math.PI], between),
    pitch: pick(cam.pitch ?? 0.2, between),
    distance: pick(cam.distance ?? 10, between),
  };
  const n = s.maxAttempts ?? s.attempts ?? cfg.attempts ?? 32;
  const dims = cfg.candidateDims ?? 4;
  const candidates = Array.from({ length: n }, (_, i) => ({
    i,
    u: Array.from({ length: dims }, () => Math.round(rand() * 1e6) / 1e6),
  }));
  return {
    id: String(seed),
    seed,
    slot,
    stratum: s.id,
    hour,
    camera,
    candidates,
    params: s.params ?? null,
  };
}

/**
 * The two sets. fixed: the project's regression seeds (same every run). heldout: fresh seeds drawn from a
 * recorded nonce, one per slot in rotation (so every stratum is covered), disjoint from the fixed set.
 * Never tune against held-out frames; report them separately.
 */
export function buildSets(cfg, { nonce, heldoutCount } = {}) {
  const total = totalSlots(cfg);
  const fixed = [...new Set(cfg.sets?.fixed ?? [])];
  for (const f of fixed) planShot(f, cfg); // validates suffixes
  const count = heldoutCount ?? cfg.sets?.heldout?.count ?? total;
  const n = nonce ?? crypto.randomBytes(4).readUInt32LE(0);
  const rand = mulberry32(n);
  const order = Array.from({ length: total }, (_, i) => i + 1);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const fixedSet = new Set(fixed);
  const heldout = [];
  for (let i = 0; heldout.length < count; i++) {
    const seed = (1000 + Math.floor(rand() * 9_000_000)) * 100 + order[i % total];
    if (!fixedSet.has(seed) && !heldout.includes(seed)) heldout.push(seed);
  }
  return { nonce: n, fixed, heldout };
}

/** Stable hash of the config parts that change planning (for replay records). */
export function planningHash(cfg) {
  const relevant = {
    strata: cfg.strata,
    time: cfg.time ?? null,
    attempts: cfg.attempts ?? null,
    candidateDims: cfg.candidateDims ?? null,
    settleMs: cfg.settleMs ?? null,
    setupArgs: cfg.setupArgs ?? null,
  };
  return crypto.createHash("sha256").update(JSON.stringify(relevant)).digest("hex").slice(0, 16);
}
