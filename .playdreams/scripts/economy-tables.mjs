// economy-tables — the declarative half of the economy CSV surface (T3 split, 300-line cap): table
// definitions (header + stable key column per input table), the scalar-assumptions path map, and
// the entity<->flat-record flattening (segments iap.*, faucets adoption.*, and drains
// continueOffer.* dotted columns). The typed CELL codec lives in economy-cell-codec.mjs and the
// delta/import/export machinery that consumes these lives in economy-sheet.mjs.
import {
  BYTIER,
  BYTIER_CELL,
  carryNote,
  decodeCell,
  encodeCell,
  isSchedule,
  T,
} from "./economy-cell-codec.mjs";

export { BYTIER, BYTIER_CELL, carryNote, decodeCell, encodeCell, isSchedule, T };

// A drain's near-win continue-offer rider (v3 monetization layer) flattens to dotted columns; the
// sim inputs are benchmarks, the move counts design/display metadata (integers).
const CO_PREFIX = "continueOffer.";
const CO_KEYS = ["winAfterContinue", "adShare", "movesForCurrency", "movesForAd"];

export const TABLES = {
  currencies: { key: "id", cols: { id: T.STR, kind: T.STR, start: T.NUM, max: T.BM } },
  faucets: {
    key: "id",
    cols: {
      id: T.STR,
      currency: T.STR,
      amount: T.BM,
      per: T.STR,
      probability: T.NUM,
      capPerDay: T.NUM,
      rewardedAd: T.BOOL,
    },
    dynamicPrefix: "adoption.",
  },
  drains: {
    key: "id",
    cols: {
      id: T.STR,
      currency: T.STR,
      amount: T.BM,
      per: T.STR,
      probability: T.NUM,
      optional: T.BOOL,
      onFail: T.BOOL,
      "continueOffer.winAfterContinue": T.BM,
      "continueOffer.adShare": T.BM,
      "continueOffer.movesForCurrency": T.NUM,
      "continueOffer.movesForAd": T.NUM,
    },
  },
  progression: {
    key: "upTo",
    cols: { upTo: T.NUM, winRate: T.BM, minutesPerAttempt: T.BM, nearWinRate: T.BM },
  },
  segments: {
    key: "id",
    cols: {
      id: T.STR,
      share: T.BM,
      sessionsPerDay: T.BM,
      minutesPerSession: T.BM,
      iapPackId: T.STR,
      iapPropensityPerDay: T.BM,
    },
  },
  monetization: { key: "id", cols: { id: T.STR, usd: T.NUM, oneTime: T.BOOL, grants: T.GRANTS } },
  assumptions: { key: "key", cols: { key: T.STR, value: T.ANY } },
};
export const INPUT_TABLES = Object.keys(TABLES);

// Scalar assumptions: CSV key -> model path. schemaVersion is a stamp (checked, never applied);
// assumptions rows are never deleted from the model by their absence (scalars, not keyed entities).
export const ASSUMPTION_PATHS = {
  horizonDays: ["horizonDays"],
  "progression.unit": ["progression", "unit"],
  "churn.d1": ["churn", "baseline", "d1"],
  "churn.d7": ["churn", "baseline", "d7"],
  "churn.d30": ["churn", "baseline", "d30"],
  "churn.grindWallMinutes": ["churn", "grindWallMinutes"],
  "churn.frictionSurvival.grindWall": ["churn", "frictionSurvival", "grindWall"],
  "churn.frictionSurvival.starved": ["churn", "frictionSurvival", "starved"],
  "thresholds.starvedDays": ["thresholds", "starvedDays"],
  "thresholds.inflationMultiple": ["thresholds", "inflationMultiple"],
  "progression.levelModel": ["progression", "levelModel"],
  "monetization.channel": ["monetization", "channel"],
  "sensitivity.sessionsPerDay": ["sensitivity", "sessionsPerDay"],
  "sensitivity.winRate": ["sensitivity", "winRate"],
  "sensitivity.propensityPerDay": ["sensitivity", "propensityPerDay"],
  "ads.interstitialPerSession": ["monetization", "ads", "interstitialPerSession"],
  "ads.ecpmUsd": ["monetization", "ads", "ecpmUsd"],
  "ads.rewardedEcpmUsd": ["monetization", "ads", "rewardedEcpmUsd"],
};
export const getPath = (obj, path) => path.reduce((o, k) => o?.[k], obj);
export const setPath = (obj, path, v) => {
  let o = obj;
  for (const k of path.slice(0, -1)) {
    if (o[k] == null) o[k] = {};
    o = o[k];
  }
  o[path[path.length - 1]] = v;
};

// -- entity <-> flat record ----------------------------------------------------------------------
export const COLLECTIONS = {
  currencies: (m) => m.currencies,
  faucets: (m) => m.faucets,
  drains: (m) => m.drains,
  progression: (m) => m.progression?.tiers,
  segments: (m) => m.segments,
  monetization: (m) => m.monetization?.iapCatalog,
};
export const ensureCollection = (m, name) => {
  if (name === "progression") {
    if (m.progression == null) m.progression = {};
    if (m.progression.tiers == null) m.progression.tiers = [];
    return m.progression.tiers;
  }
  if (name === "monetization") {
    if (m.monetization == null) m.monetization = {};
    if (m.monetization.iapCatalog == null) m.monetization.iapCatalog = [];
    return m.monetization.iapCatalog;
  }
  if (m[name] == null) m[name] = [];
  return m[name];
};

export function entityToFlat(table, entity, dynamicCols = []) {
  if (table === "segments") {
    const { iap, ...rest } = entity;
    return { ...rest, iapPackId: iap?.packId, iapPropensityPerDay: iap?.propensityPerDay };
  }
  if (table === "faucets") {
    const { adoption, ...rest } = entity;
    const flat = { ...rest };
    for (const c of dynamicCols) flat[c] = adoption?.[c.slice("adoption.".length)];
    return flat;
  }
  if (table === "drains") {
    const { continueOffer, ...rest } = entity;
    const flat = { ...rest };
    for (const k of CO_KEYS) flat[CO_PREFIX + k] = continueOffer?.[k];
    return flat;
  }
  return { ...entity };
}

export function flatToEntity(table, flat) {
  // A (byTier) sentinel cell (BYTIER) is JSON-authored — a schedule can't be created via CSV, so
  // drop it on an add (never write the marker into the entity).
  const clean = Object.fromEntries(
    Object.entries(flat).filter(([, v]) => v !== undefined && v !== BYTIER),
  );
  if (table === "segments") {
    const { iapPackId, iapPropensityPerDay, ...rest } = clean;
    return {
      ...rest,
      iap:
        iapPackId === undefined
          ? null
          : { packId: iapPackId, propensityPerDay: iapPropensityPerDay },
    };
  }
  if (table === "faucets") {
    const entity = {};
    const adoption = {};
    for (const [k, v] of Object.entries(clean)) {
      if (k.startsWith("adoption.")) adoption[k.slice("adoption.".length)] = v;
      else entity[k] = v;
    }
    if (Object.keys(adoption).length) entity.adoption = adoption;
    return entity;
  }
  if (table === "drains") {
    const entity = {};
    const continueOffer = {};
    for (const [k, v] of Object.entries(clean)) {
      if (k.startsWith(CO_PREFIX)) continueOffer[k.slice(CO_PREFIX.length)] = v;
      else entity[k] = v;
    }
    if (Object.keys(continueOffer).length) entity.continueOffer = continueOffer;
    return entity;
  }
  return clean;
}

// Field-level setter for modify changes (handles the segments-iap, faucets-adoption, and
// drains-continueOffer flattening).
export function setFlatField(table, entity, field, value) {
  if (table === "segments" && (field === "iapPackId" || field === "iapPropensityPerDay")) {
    if (field === "iapPackId" && value === undefined) {
      entity.iap = null;
      return;
    }
    if (entity.iap == null) entity.iap = {};
    entity.iap[field === "iapPackId" ? "packId" : "propensityPerDay"] = value;
    return;
  }
  if (table === "faucets" && field.startsWith("adoption.")) {
    const seg = field.slice("adoption.".length);
    if (value === undefined) {
      if (entity.adoption) delete entity.adoption[seg];
    } else {
      if (entity.adoption == null) entity.adoption = {};
      entity.adoption[seg] = value;
    }
    return;
  }
  if (table === "drains" && field.startsWith(CO_PREFIX)) {
    const sub = field.slice(CO_PREFIX.length);
    if (value === undefined) {
      if (entity.continueOffer) {
        delete entity.continueOffer[sub];
        if (!Object.keys(entity.continueOffer).length) delete entity.continueOffer;
      }
    } else {
      if (entity.continueOffer == null) entity.continueOffer = {};
      entity.continueOffer[sub] = value;
    }
    return;
  }
  if (value === undefined) delete entity[field];
  else entity[field] = value;
}
