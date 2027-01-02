// Which provider serves Wan 2.2, the default Sprites video model. The model is the same open
// weights on two hosts — RunComfy (wan.mjs) and Alibaba Cloud Model Studio (wan-dashscope.mjs) —
// and the host is per user and per project:
//   - exactly one provider key present  -> that provider;
//   - both present                      -> the project setting (video.wanProvider in
//                                          .playdreams/config.json), else RunComfy;
//   - none present                      -> the setting, else RunComfy (shown "(no token)").
// Pure: the caller passes secretsPresent (presence only, never a value) and the setting.
import { DASHSCOPE_WAN_MODEL_ID } from "./wan-dashscope-modes.mjs";
import { WAN_MODEL_ID } from "./wan-modes.mjs";

export const WAN_PROVIDERS = Object.freeze({
  runcomfy: { modelId: WAN_MODEL_ID, keyEnv: "RUNCOMFY_TOKEN", label: "RunComfy" },
  dashscope: {
    modelId: DASHSCOPE_WAN_MODEL_ID,
    keyEnv: "DASHSCOPE_API_KEY",
    label: "Alibaba Cloud",
  },
});
export const WAN_PROVIDER_IDS = Object.freeze(Object.keys(WAN_PROVIDERS));
export const DEFAULT_WAN_PROVIDER = "runcomfy";

const valid = (p) => (Object.hasOwn(WAN_PROVIDERS, p) ? p : null);

/** { providerId, modelId, source: "only-key" | "config" | "default" | "no-key" }. */
export function resolveWanProvider({ secretsPresent = {}, setting } = {}) {
  const keyed = WAN_PROVIDER_IDS.filter((p) => secretsPresent?.[p]);
  const chosen = valid(setting);
  let providerId;
  let source;
  if (keyed.length === 1) [providerId, source] = [keyed[0], "only-key"];
  else if (keyed.length > 1)
    [providerId, source] = [chosen ?? DEFAULT_WAN_PROVIDER, chosen ? "config" : "default"];
  else [providerId, source] = [chosen ?? DEFAULT_WAN_PROVIDER, "no-key"];
  return { providerId, modelId: WAN_PROVIDERS[providerId].modelId, source };
}

/**
 * The Wan model id an explicit provider override names. Throws (BAD_FIELD-shaped message) when the
 * provider is unknown, or when `model` is given and belongs to a different provider.
 */
export function wanModelForProvider(provider, model) {
  if (!valid(provider))
    throw new Error(`provider must be one of ${WAN_PROVIDER_IDS.join(" | ")} (got "${provider}")`);
  const want = WAN_PROVIDERS[provider].modelId;
  if (model !== undefined && model !== want)
    throw new Error(
      `model "${model}" is not served by provider "${provider}" (its Wan 2.2 model is ${want})`,
    );
  return want;
}
