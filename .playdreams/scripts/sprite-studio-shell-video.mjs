// The Generate modal's video data for the Sprites shell (split out of sprite-studio-shell.mjs).
import { videoModelTable } from "./video-providers/index.mjs";
import { MAGENTA_PROMPT_SUFFIX } from "./video-providers/prompt-suffix.mjs";

// Embed a value in an inline <script> safely: only `<` can end the script element early, so escape
// it. The value is server-authored (the provider registry), never user input.
export const embed = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

// The video model table + magenta suffix the Generate modal reads, server-derived so the client
// never carries its own pricing. Injected only where the modal lives (the Sprites route).
export function videoDataScript(route, video) {
  if (route !== "studio") return "";
  // Every registered provider's models (Wan 2.2 on RunComfy and Alibaba Cloud, Omni), each with its
  // key presence (never a value) and the default flagged: Wan 2.2 on the resolved provider.
  const models = videoModelTable(video ?? {}).map(
    ({ model: m, providerId, keyEnv, keyPresent, isDefault }) => ({
      id: m.id,
      label: m.label ?? m.id,
      providerId,
      keyEnv,
      keyPresent,
      isDefault,
      nativeFps: m.nativeFps ?? null,
      conditioning: m.conditioning ?? [],
      modes: (m.modes ?? []).map((md) => ({
        durationSec: md.durationSec,
        resolution: md.resolution,
        aspectRatio: md.aspectRatio,
        usd: md.usd,
      })),
    }),
  );
  return `<script>window.SS_VIDEO_MODELS=${embed(models)};window.SS_MAGENTA_SUFFIX=${embed(MAGENTA_PROMPT_SUFFIX)};</script>`;
}
