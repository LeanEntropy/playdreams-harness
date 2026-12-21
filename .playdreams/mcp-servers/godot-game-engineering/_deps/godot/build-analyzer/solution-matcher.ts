/**
 * Solution Matcher Module
 *
 * Matches extracted errors against the build-error-knowledge base
 * and returns ranked solutions with confidence scores.
 *
 * Confidence Scoring Formula:
 * - Pattern match: 40% weight
 * - Keyword overlap: 30% weight
 * - Context similarity: 20% weight
 * - Success rate boost: 10% weight
 *
 * @module _deps/godot/build-analyzer/solution-matcher
 *
 * NOTE (harness bundle): repathed for the self-contained gge MCP bundle.
 * The knowledge base is read MODULE-RELATIVE from the bundled
 * `resources/build-error-knowledge` directory (not process.cwd()), so the
 * matcher works regardless of the directory the server is launched from.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ExtractedError,
  type MatchedSolution,
  type SolutionMatcherOptions,
  type SolutionStep,
  type SearchIndexEntry,
  type ErrorCategory,
  CONFIDENCE_THRESHOLD,
  MIN_DISPLAY_CONFIDENCE,
  SUCCESS_RATE_BOOST,
  DEFAULT_ANALYZER_CONFIG,
} from "./types";

// =============================================================================
// Constants
// =============================================================================

/** Scoring weights - must sum to 1.0 */
const WEIGHT_PATTERN = 0.4;
const WEIGHT_KEYWORD = 0.3;
const WEIGHT_CONTEXT = 0.2;
const WEIGHT_SUCCESS = 0.1;

/** Minimum attempts before applying success rate boost */
const MIN_ATTEMPTS_FOR_BOOST = 3;

/** Success rate threshold for applying boost */
const SUCCESS_RATE_THRESHOLD = 0.7;

// =============================================================================
// Lazy-Loading Cache (Singleton Pattern)
// =============================================================================

interface KnowledgeBaseCache {
  searchIndex: SearchIndexEntry[] | null;
  solutionFiles: Map<string, ParsedSolution>;
  lastLoadTime: number;
}

interface ParsedSolution {
  title: string;
  description: string;
  steps: SolutionStep[];
  claudeHints: string[];
  preventionTips: string[];
  relatedErrors: string[];
  keywords: string[];
}

/** Singleton cache instance */
let cache: KnowledgeBaseCache = {
  searchIndex: null,
  solutionFiles: new Map(),
  lastLoadTime: 0,
};

/** Cache TTL in milliseconds (5 minutes) */
const CACHE_TTL = 5 * 60 * 1000;

/**
 * Get the knowledge base path.
 *
 * Harness bundle: resolved MODULE-RELATIVE to the bundled knowledge directory.
 * This file lives at `<gge>/_deps/godot/build-analyzer/solution-matcher.ts`,
 * so the bundled knowledge sits at `../../../resources/build-error-knowledge`.
 */
function getKnowledgeBasePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // _deps/godot/build-analyzer -> gge root (3 up) -> resources/...
  return path.resolve(here, "..", "..", "..", DEFAULT_ANALYZER_CONFIG.knowledgeBasePath);
}

/**
 * Check if cache is valid (not expired).
 */
function isCacheValid(): boolean {
  if (!cache.searchIndex) return false;
  return Date.now() - cache.lastLoadTime < CACHE_TTL;
}

/**
 * Load search index with lazy-loading and caching.
 */
async function getSearchIndex(): Promise<SearchIndexEntry[]> {
  if (isCacheValid() && cache.searchIndex) {
    return cache.searchIndex;
  }

  const indexPath = path.join(getKnowledgeBasePath(), "search_index.json");

  try {
    const content = await fs.readFile(indexPath, "utf-8");
    cache.searchIndex = JSON.parse(content) as SearchIndexEntry[];
    cache.lastLoadTime = Date.now();
    return cache.searchIndex;
  } catch (error) {
    console.error("[BUILD-ANALYZER] Failed to load search index:", error);
    return [];
  }
}

/**
 * Load and parse a solution markdown file.
 */
async function getSolutionFile(
  solutionPath: string,
): Promise<ParsedSolution | null> {
  // Check cache first
  if (cache.solutionFiles.has(solutionPath)) {
    return cache.solutionFiles.get(solutionPath)!;
  }

  const fullPath = path.join(getKnowledgeBasePath(), "errors", solutionPath);

  try {
    const content = await fs.readFile(fullPath, "utf-8");
    const parsed = parseSolutionMarkdown(content);
    cache.solutionFiles.set(solutionPath, parsed);
    return parsed;
  } catch (error) {
    console.error(
      `[BUILD-ANALYZER] Failed to load solution file ${solutionPath}:`,
      error,
    );
    return null;
  }
}

/**
 * Parse solution markdown file into structured data.
 */
function parseSolutionMarkdown(content: string): ParsedSolution {
  const lines = content.split("\n");
  const result: ParsedSolution = {
    title: "",
    description: "",
    steps: [],
    claudeHints: [],
    preventionTips: [],
    relatedErrors: [],
    keywords: [],
  };

  let currentSection = "";
  let currentSolution: SolutionStep | null = null;
  let inCodeBlock = false;

  for (const line of lines) {
    // Track code blocks to avoid parsing them
    if (line.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;

    // Parse title (H1)
    if (line.startsWith("# ") && !result.title) {
      result.title = line.substring(2).trim();
      continue;
    }

    // Parse section headers (H2)
    if (line.startsWith("## ")) {
      currentSection = line.substring(3).trim().toLowerCase();
      continue;
    }

    // Parse solution headers (H3)
    if (line.startsWith("### Solution")) {
      if (currentSolution) {
        result.steps.push(currentSolution);
      }
      currentSolution = {
        title: line.substring(4).trim(),
        description: "",
      };
      continue;
    }

    // Parse content based on current section
    if (currentSection === "description" && line.trim()) {
      result.description += (result.description ? " " : "") + line.trim();
    }

    // Parse applicable when
    if (line.startsWith("**Applicable when**:") && currentSolution) {
      currentSolution.applicableWhen = line.substring(20).trim();
    }

    // Parse fix steps
    if (
      currentSection.includes("solution") &&
      currentSolution &&
      line.match(/^\d+\./)
    ) {
      currentSolution.description +=
        (currentSolution.description ? "\n" : "") + line.trim();
    }

    // Parse Claude prompt hints
    if (
      line.includes("Claude prompt hint") ||
      line.includes("**Claude prompt hint**:")
    ) {
      const nextLineIndex = lines.indexOf(line) + 1;
      if (nextLineIndex < lines.length) {
        const hintLine = lines[nextLineIndex];
        if (hintLine.startsWith('"') || hintLine.startsWith('"')) {
          result.claudeHints.push(hintLine.replace(/^["']|["']$/g, "").trim());
        }
      }
    }

    // Parse prevention tips
    if (currentSection === "prevention tips" && line.startsWith("-")) {
      result.preventionTips.push(line.substring(1).trim());
    }

    // Parse related errors
    if (currentSection === "related errors" && line.startsWith("-")) {
      result.relatedErrors.push(line.substring(1).trim());
    }

    // Parse keywords
    if (line.startsWith("- **Keywords**:")) {
      const keywords = line
        .substring(15)
        .trim()
        .split(",")
        .map((k) => k.trim());
      result.keywords.push(...keywords);
    }
  }

  // Add last solution if any
  if (currentSolution) {
    result.steps.push(currentSolution);
  }

  return result;
}

/**
 * Clear the knowledge base cache.
 * Useful for testing or when knowledge base files are updated.
 */
export function clearCache(): void {
  cache = {
    searchIndex: null,
    solutionFiles: new Map(),
    lastLoadTime: 0,
  };
}

// =============================================================================
// Scoring Functions
// =============================================================================

/**
 * Calculate pattern match score (0-1).
 * Tests if error message matches any patterns in the search index entry.
 */
function calculatePatternScore(
  error: ExtractedError,
  entry: SearchIndexEntry,
): number {
  const message = error.message.toLowerCase();
  const rawOutput = error.rawOutput.join(" ").toLowerCase();
  let matchCount = 0;
  const totalPatterns = entry.patterns.length;

  for (const pattern of entry.patterns) {
    try {
      const regex = new RegExp(pattern, "i");
      if (regex.test(message) || regex.test(rawOutput)) {
        matchCount++;
      }
    } catch {
      // If regex is invalid, try simple string match
      const lowerPattern = pattern.toLowerCase();
      if (message.includes(lowerPattern) || rawOutput.includes(lowerPattern)) {
        matchCount++;
      }
    }
  }

  // Return ratio of matched patterns, boosted by confidence weight
  const rawScore = totalPatterns > 0 ? matchCount / totalPatterns : 0;
  return Math.min(1, rawScore * entry.confidenceWeight);
}

/**
 * Calculate keyword overlap score (0-1).
 * Measures how many keywords from the entry appear in the error.
 */
function calculateKeywordScore(
  error: ExtractedError,
  entry: SearchIndexEntry,
): number {
  const errorText =
    `${error.message} ${error.rawOutput.join(" ")} ${error.errorType}`.toLowerCase();
  let matchCount = 0;

  for (const keyword of entry.keywords) {
    if (errorText.includes(keyword.toLowerCase())) {
      matchCount++;
    }
  }

  return entry.keywords.length > 0 ? matchCount / entry.keywords.length : 0;
}

/**
 * Calculate context similarity score (0-1).
 * Compares error context (file, category) with solution metadata.
 */
function calculateContextScore(
  error: ExtractedError,
  entry: SearchIndexEntry,
): number {
  let score = 0;

  // Category match is a strong signal
  if (error.category === entry.category) {
    score += 0.5;
  }

  // Error type match is very strong
  if (error.errorType === entry.errorType) {
    score += 0.4;
  }

  // Check common causes against error message
  const errorText = error.message.toLowerCase();
  for (const cause of entry.commonCauses) {
    if (errorText.includes(cause.toLowerCase())) {
      score += 0.1;
      break; // Only count once
    }
  }

  return Math.min(1, score);
}

/**
 * Calculate success rate score (0-1).
 * Based on historical success data from learning pipeline.
 */
function calculateSuccessScore(entry: SearchIndexEntry): number {
  if (entry.attemptCount < MIN_ATTEMPTS_FOR_BOOST) {
    return 0.5; // Neutral score when not enough data
  }

  const successRate = entry.successCount / entry.attemptCount;
  return successRate;
}

/**
 * Apply success rate boost if applicable.
 * Multiplies confidence by SUCCESS_RATE_BOOST for high-performing solutions.
 */
function applySuccessBoost(
  confidence: number,
  entry: SearchIndexEntry,
  applyBoost: boolean,
): number {
  if (!applyBoost) return confidence;

  if (entry.attemptCount >= MIN_ATTEMPTS_FOR_BOOST) {
    const successRate = entry.successCount / entry.attemptCount;
    if (successRate >= SUCCESS_RATE_THRESHOLD) {
      return Math.min(1, confidence * SUCCESS_RATE_BOOST);
    }
  }

  return confidence;
}

/**
 * Calculate total confidence score for an error-solution match.
 */
function calculateConfidence(
  error: ExtractedError,
  entry: SearchIndexEntry,
  shouldApplyBoost: boolean,
): number {
  const patternScore = calculatePatternScore(error, entry);
  const keywordScore = calculateKeywordScore(error, entry);
  const contextScore = calculateContextScore(error, entry);
  const successScore = calculateSuccessScore(entry);

  // Weighted sum
  let confidence =
    patternScore * WEIGHT_PATTERN +
    keywordScore * WEIGHT_KEYWORD +
    contextScore * WEIGHT_CONTEXT +
    successScore * WEIGHT_SUCCESS;

  // Apply boost for high-performing solutions
  if (shouldApplyBoost) {
    confidence = applySuccessBoost(confidence, entry, shouldApplyBoost);
  }

  return confidence;
}

// =============================================================================
// Main Matching Function
// =============================================================================

/**
 * Match errors against the knowledge base and return ranked solutions.
 *
 * @param errors - Extracted errors from build logs
 * @param options - Matching options
 * @returns Matched solutions sorted by confidence (highest first)
 */
export async function matchSolutions(
  errors: ExtractedError[],
  options: SolutionMatcherOptions = {},
): Promise<MatchedSolution[]> {
  const {
    limit = DEFAULT_ANALYZER_CONFIG.maxSolutions,
    minConfidence = MIN_DISPLAY_CONFIDENCE,
    applySuccessBoost: applyBoost = DEFAULT_ANALYZER_CONFIG.applySuccessBoosts,
  } = options;

  if (errors.length === 0) {
    return [];
  }

  const searchIndex = await getSearchIndex();
  if (searchIndex.length === 0) {
    console.warn("[BUILD-ANALYZER] Search index is empty");
    return [];
  }

  // Track best matches per solution ID (avoid duplicates)
  const matchMap = new Map<
    string,
    { confidence: number; error: ExtractedError; entry: SearchIndexEntry }
  >();

  // Match each error against each search index entry
  for (const error of errors) {
    for (const entry of searchIndex) {
      const confidence = calculateConfidence(error, entry, applyBoost);

      // Skip if below minimum confidence
      if (confidence < minConfidence) continue;

      // Keep the best match for each solution
      const existing = matchMap.get(entry.id);
      if (!existing || confidence > existing.confidence) {
        matchMap.set(entry.id, { confidence, error, entry });
      }
    }
  }

  // Build MatchedSolution objects
  const solutions: MatchedSolution[] = [];

  for (const [solutionId, match] of matchMap) {
    const solutionFile = await getSolutionFile(match.entry.solutionFile);

    // Build Claude hint with placeholders replaced
    let claudeHint: string | null = null;
    if (solutionFile && solutionFile.claudeHints.length > 0) {
      claudeHint = solutionFile.claudeHints[0]
        .replace("{file}", match.error.file || "the file")
        .replace("{line}", match.error.line?.toString() || "the line")
        .replace("{error_message}", match.error.message);
    }

    // Calculate success rate
    const successRate =
      match.entry.attemptCount >= MIN_ATTEMPTS_FOR_BOOST
        ? match.entry.successCount / match.entry.attemptCount
        : null;

    solutions.push({
      solutionId,
      title: solutionFile?.title || match.entry.name,
      category: match.entry.category as ErrorCategory,
      confidence: match.confidence,
      steps: solutionFile?.steps || [],
      claudeHint,
      applicableWhen: solutionFile?.steps[0]?.applicableWhen || null,
      description: solutionFile?.description || "",
      preventionTips: solutionFile?.preventionTips || [],
      relatedErrors: solutionFile?.relatedErrors || match.entry.commonCauses,
      solutionFile: match.entry.solutionFile,
      eligibleForInjection: match.confidence >= CONFIDENCE_THRESHOLD,
      successRate,
    });
  }

  // Sort by confidence (highest first) and limit
  solutions.sort((a, b) => b.confidence - a.confidence);
  return solutions.slice(0, limit);
}

/**
 * Get the top solution for a set of errors.
 * Returns null if no solutions meet the minimum confidence threshold.
 */
export async function getTopSolution(
  errors: ExtractedError[],
  options: SolutionMatcherOptions = {},
): Promise<MatchedSolution | null> {
  const solutions = await matchSolutions(errors, { ...options, limit: 1 });
  return solutions.length > 0 ? solutions[0] : null;
}

/**
 * Check if any solution is eligible for AI injection.
 */
export async function hasInjectableSolution(
  errors: ExtractedError[],
): Promise<boolean> {
  const solutions = await matchSolutions(errors, {
    minConfidence: CONFIDENCE_THRESHOLD,
    limit: 1,
  });
  return solutions.length > 0;
}

/**
 * Get Claude hints for errors that meet the confidence threshold.
 * Only returns hints for solutions with confidence >= CONFIDENCE_THRESHOLD.
 */
export async function getClaudeHints(
  errors: ExtractedError[],
): Promise<string[]> {
  const solutions = await matchSolutions(errors, {
    minConfidence: CONFIDENCE_THRESHOLD,
  });
  return solutions
    .filter((s) => s.claudeHint && s.eligibleForInjection)
    .map((s) => s.claudeHint!);
}

/**
 * Refresh success rates from database.
 * Called by learning service when stats are updated.
 *
 * @param stats - Map of solution ID to { successCount, attemptCount }
 */
export async function updateSuccessRates(
  stats: Map<string, { successCount: number; attemptCount: number }>,
): Promise<void> {
  const searchIndex = await getSearchIndex();

  for (const entry of searchIndex) {
    const entryStats = stats.get(entry.id);
    if (entryStats) {
      entry.successCount = entryStats.successCount;
      entry.attemptCount = entryStats.attemptCount;
    }
  }
}
