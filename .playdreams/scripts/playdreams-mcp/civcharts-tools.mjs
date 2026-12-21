// The `civcharts` group: one read-only tool over the CivCharts API (lib/civcharts-client.mjs).
// It always lists, key or not; a call without a key (or with no network, a busy API, an unwritable
// cache for an unverified key) is a tool error reading `civcharts unavailable: <code>: <why>`.
// Building the tool touches no disk and no network, and a handler never throws, so a civcharts
// fault cannot stop the server or another group.
import { CivchartsError, civchartsGet, ENDPOINTS } from "../lib/civcharts-client.mjs";
import { redactSecrets } from "../lib/redact-secrets.mjs";

const str = { type: "string" };
const int = { type: "integer", minimum: 0 };

export const CIVCHARTS_INPUT = Object.freeze({
  type: "object",
  properties: {
    endpoint: {
      type: "string",
      enum: Object.keys(ENDPOINTS),
      description: "status lists endpoints, quotas and label definitions",
    },
    id: {
      type: "string",
      description: "game id android:<package> | ios:<number>, or a trend/publisher id",
    },
    q: str,
    store: str,
    hq: str,
    country: str,
    chart: str,
    category: str,
    date: str,
    from: str,
    to: str,
    label: str,
    kind: str,
    days: int,
    offset: int,
    limit: int,
    all: { type: "boolean", description: "follow continuation links (list endpoints, publisher)" },
    fresh: { type: "boolean" },
  },
  required: ["endpoint"],
  additionalProperties: false,
});

const toolError = (text) => ({ content: [{ type: "text", text }], isError: true });

/** civchartsTools({ root, fetchImpl, osEnv, get }) → the civcharts tools (`get` is the test seam). */
export function civchartsTools({ root, fetchImpl, osEnv, get = civchartsGet } = {}) {
  return [
    {
      name: "civcharts_get",
      description:
        "Read CivCharts store-chart data (charts, games, history, trends, publishers). Call endpoint=status first for endpoints, quotas and label definitions. Data: CivCharts (civcharts.com).",
      inputSchema: CIVCHARTS_INPUT,
      annotations: { readOnlyHint: true, openWorldHint: true },
      handler: async (args) => {
        const { endpoint, all, fresh, ...params } = args ?? {};
        try {
          return await get({
            root,
            endpoint,
            params,
            all: all === true,
            fresh: fresh === true,
            fetchImpl,
            osEnv,
          });
        } catch (e) {
          if (e instanceof CivchartsError) return toolError(e.message);
          return toolError(
            `civcharts unavailable: error: ${redactSecrets(String(e?.message ?? e))}`,
          );
        }
      },
    },
  ];
}
