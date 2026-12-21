// The models a per-model monthly budget is shown for (the Settings page, budget.mjs show): every
// image model of the studio catalogue and every video model of the provider registry, by the id a
// reservation records. Read-only over both registries; kept apart from model-budget.mjs so the
// budget-guard hook never loads the catalogue.
import { IMAGE_MODELS } from "./sprite-studio-backends.mjs";
import { listProviders } from "./video-providers/index.mjs";

/** [{ id, kind: "image" | "video", label }], each id once, in catalogue order. */
export function catalogueModels() {
  const out = [];
  const seen = new Set();
  const add = (id, kind, label) => {
    if (typeof id !== "string" || seen.has(id)) return;
    seen.add(id);
    out.push({ id, kind, label: label ?? id });
  };
  for (const m of IMAGE_MODELS) add(m.id, "image", m.label);
  for (const p of listProviders()) for (const m of p.models ?? []) add(m.id, "video", m.label);
  return out;
}
