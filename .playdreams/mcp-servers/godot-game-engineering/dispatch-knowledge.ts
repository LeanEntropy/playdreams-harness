/**
 * The knowledge tools of the Godot Game Engineering server, plus the result helpers every
 * handler shares. Pure: no MCP SDK. dispatch.ts routes here; the bundled dist/dispatch.mjs (the
 * unified playdreams server) calls through dispatch.ts.
 */

import { TOOLS } from "./tools";
import { ACTION_TOOLS } from "./action-tools";
import {
  findRecipes,
  getBlueprint,
  getRecipe,
  listBlueprints,
  listRecipes,
  loadIndex,
  searchRecipes,
} from "./knowledge-loader";
import type { SearchRecipesOptions } from "./knowledge-loader";
import {
  getTechnicalDesign,
  hasTechnicalDesign,
  listTechnicalDesigns,
} from "./technical-design-loader";
import {
  searchAddons,
  getAddonDetail,
  listAddonCategories,
} from "./_deps/addon-library/addon-loader";
import type {
  AddonCategory,
  AddonScopeFit,
} from "./_deps/addon-library/types";

export const SERVER_NAME = "godot-game-engineering";
export const SERVER_VERSION = "2.0.0";

export type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

export function toolSuccess(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export function toolText(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

export function toolError(data: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    isError: true,
  };
}

function missingParam(param: string): ToolResult {
  return toolError({ error: `Missing required parameter: ${param}` });
}

function getArg(args: unknown, key: string): string | undefined {
  return (args as Record<string, unknown>)?.[key] as string | undefined;
}

/** A knowledge tool's result, or null when `name` is not a knowledge tool. */
export function callKnowledgeTool(name: string, args: unknown): ToolResult | null {
  switch (name) {
    case "get_implementation_blueprint": {
      const genreId = getArg(args, "genre_id");
      if (!genreId) { return missingParam("genre_id"); }

      const blueprint = getBlueprint(genreId);
      if (!blueprint) {
        return toolError({
          error: `No blueprint found for genre: ${genreId}`,
          available_genres: listBlueprints(),
          hint: "If your genre is not listed, build from general Godot knowledge and Context7 docs.",
        });
      }

      const blueprintData = blueprint as unknown as Record<string, unknown>;
      const gdGenreId = blueprintData.game_design_genre_id as
        | string
        | undefined;
      if (gdGenreId) {
        blueprintData.technical_design = {
          genre_id: gdGenreId,
          has_gameplay: hasTechnicalDesign(gdGenreId),
          has_metagame: hasTechnicalDesign(gdGenreId, "metagame"),
          hint: `Call get_technical_design('${gdGenreId}') for detailed gameplay architecture.`,
        };
      }

      return toolSuccess(blueprintData);
    }

    case "get_system_recipe": {
      const system = getArg(args, "system");
      if (!system) { return missingParam("system"); }

      const genreId = getArg(args, "genre_id");

      const exactRecipe = getRecipe(system);
      if (exactRecipe) { return toolSuccess(exactRecipe); }

      const matches = findRecipes(system, genreId);
      if (matches.length > 0) { return toolSuccess(matches[0]); }

      return toolError({
        error: `No recipe found for system: ${system}${genreId ? ` (genre: ${genreId})` : ""}`,
        available_recipes: listRecipes(),
        hint: "Use Context7 MCP for Godot API docs when no recipe is available (match the lib id to the project's version: godotengine_en_<major>_<minor>, e.g. godotengine_en_4_8).",
      });
    }

    case "get_technical_design": {
      const genreId = getArg(args, "genre_id");
      if (!genreId) { return missingParam("genre_id"); }

      const type = getArg(args, "type") || "gameplay";
      const content = getTechnicalDesign(
        genreId,
        type as "gameplay" | "metagame",
      );

      if (!content && type === "metagame") {
        return toolText(
          `No metagame technical design available for '${genreId}'. Core gameplay design is available via get_technical_design('${genreId}').`,
        );
      }

      if (!content) {
        return toolError({
          error: `No technical design found for genre: ${genreId}`,
          available_genres: listTechnicalDesigns(),
          hint: "Use the genre path format, e.g. 'casual/arcade/platformer'.",
        });
      }

      return toolText(content);
    }

    case "search_addons": {
      const query = getArg(args, "query");
      if (!query) { return missingParam("query"); }

      const typedArgs = args as Record<string, unknown>;
      const results = searchAddons({
        query,
        category: getArg(args, "category") as AddonCategory | undefined,
        web_compatible: typedArgs.web_compatible as boolean | undefined,
        scope: getArg(args, "scope") as AddonScopeFit | undefined,
        limit: typedArgs.limit as number | undefined,
      });

      if (results.length === 0) {
        return toolSuccess({
          results: [],
          message: `No addons found matching "${query}"`,
          available_categories: listAddonCategories(),
          hint: "Try a broader search term or different category.",
        });
      }

      return toolSuccess({ results, total: results.length });
    }

    case "get_addon_details": {
      const addonId = getArg(args, "addon_id");
      if (!addonId) { return missingParam("addon_id"); }

      const detail = getAddonDetail(addonId);
      if (!detail) {
        return toolError({
          error: `Addon not found: ${addonId}`,
          hint: 'Use search_addons to find available addons by name or category.',
        });
      }

      return toolSuccess(detail);
    }

    case "search_recipes": {
      const query = getArg(args, "query");
      if (!query) { return missingParam("query"); }

      const typedArgs = args as Record<string, unknown>;
      const limit = typedArgs.limit as number | undefined;
      const cappedLimit = Math.min(limit ?? 10, 25);
      const options: SearchRecipesOptions = {
        system: getArg(args, "system"),
        web_compatible: typedArgs.web_compatible as boolean | undefined,
        has_preview: typedArgs.has_preview as boolean | undefined,
        limit: cappedLimit,
      };

      const results = searchRecipes(query, options);
      return toolSuccess({ results, total: results.length });
    }

    case "get_server_info": {
      const index = loadIndex();
      const recipes = listRecipes();
      const blueprints = listBlueprints();
      const techDesigns = listTechnicalDesigns();
      return toolSuccess({
        server: SERVER_NAME,
        version: SERVER_VERSION,
        knowledge_tools: TOOLS.length,
        action_tools: ACTION_TOOLS.length,
        total_tools: TOOLS.length + ACTION_TOOLS.length,
        content: {
          recipes: recipes.length,
          blueprints: blueprints.length,
          technical_designs: techDesigns.length,
          index_generated_at: index.generated_at ?? null,
        },
      });
    }

    default:
      return null;
  }
}
