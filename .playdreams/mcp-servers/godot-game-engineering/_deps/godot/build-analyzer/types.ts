/**
 * Build Analyzer Types
 *
 * TypeScript interfaces and types for the Silent Build Analyzer subagent.
 * This system analyzes Godot build failures, matches errors against a knowledge base,
 * and provides solution suggestions.
 */

// =============================================================================
// Constants
// =============================================================================

/**
 * Confidence threshold for AI context injection.
 * Only inject solution hints into Claude context when confidence >= 60%.
 * Below this threshold, Claude debugs from scratch (better than misleading hints).
 *
 * @see docs/silent-build-analyzer-plan.md - Critical Constraint #1
 */
export const CONFIDENCE_THRESHOLD = 0.6;

/**
 * Minimum confidence to show solution in UI (lower than injection threshold).
 * Solutions below this aren't shown at all.
 */
export const MIN_DISPLAY_CONFIDENCE = 0.3;

/**
 * Boost multiplier for solutions with high success rate.
 * Applied when solution has successRate > 0.7 and attemptCount >= 3.
 */
export const SUCCESS_RATE_BOOST = 1.2;

// =============================================================================
// Error Categories
// =============================================================================

/**
 * Error category for classification.
 * Maps to the taxonomy.json categories in build-error-knowledge.
 */
export type ErrorCategory =
  | "gdscript"
  | "export"
  | "scene"
  | "resource"
  | "project"
  | "unknown";

/**
 * Error severity levels.
 * - critical: Blocks export entirely (e.g., missing templates)
 * - high: Script/scene errors that prevent the game from running
 * - medium: Resource issues that may cause problems
 * - low: Warnings that don't block the build
 */
export type ErrorSeverity = "critical" | "high" | "medium" | "low";

/**
 * Source of the error in the build output.
 * Used for log parsing priority (see Critical Constraint #2).
 */
export type ErrorSource = "stderr" | "stdout_error" | "stdout_pattern";

// =============================================================================
// Extracted Error Types
// =============================================================================

/**
 * An error extracted from build logs.
 * Represents a single error occurrence with all parsed metadata.
 */
export interface ExtractedError {
  /** Error category from taxonomy */
  category: ErrorCategory;

  /** Specific error type within category (e.g., "parse-error", "missing-template") */
  errorType: string;

  /** File path where error occurred (if available) */
  file: string | null;

  /** Line number in file (if available) */
  line: number | null;

  /** Column number in file (if available) */
  column: number | null;

  /** Human-readable error message */
  message: string;

  /** Raw log lines that contained this error (for context) */
  rawOutput: string[];

  /** Error severity level */
  severity: ErrorSeverity;

  /** Where in the log output this error was found */
  source: ErrorSource;

  /** Patterns that matched this error (for debugging) */
  matchedPatterns: string[];
}

/**
 * Options for error parsing.
 */
export interface ErrorParserOptions {
  /** Maximum number of context lines to include around errors */
  contextLines?: number;

  /** Whether to include warnings (not just errors) */
  includeWarnings?: boolean;

  /** Custom patterns to match in addition to built-in ones */
  additionalPatterns?: RegExp[];
}

// =============================================================================
// Solution Types
// =============================================================================

/**
 * A solution step with instructions for fixing an error.
 */
export interface SolutionStep {
  /** Step title */
  title: string;

  /** Detailed description of what to do */
  description: string;

  /** When this step/solution applies (helps user decide relevance) */
  applicableWhen?: string;
}

/**
 * A matched solution from the knowledge base.
 */
export interface MatchedSolution {
  /** Solution ID (e.g., "gdscript/parse-error") */
  solutionId: string;

  /** Human-readable title */
  title: string;

  /** Error category this solution belongs to */
  category: ErrorCategory;

  /**
   * Confidence score (0-1) for this match.
   * - >= CONFIDENCE_THRESHOLD (0.6): Eligible for AI injection
   * - >= MIN_DISPLAY_CONFIDENCE (0.3): Shown in UI
   * - < MIN_DISPLAY_CONFIDENCE: Not shown
   */
  confidence: number;

  /** Solution steps to fix the issue */
  steps: SolutionStep[];

  /**
   * Prompt hint for Claude to fix this issue.
   * Only injected if confidence >= CONFIDENCE_THRESHOLD.
   * May contain placeholders: {file}, {line}, {error_message}
   */
  claudeHint: string | null;

  /** When this solution applies */
  applicableWhen: string | null;

  /** Brief description of the solution */
  description: string;

  /** Tips to prevent this error in the future */
  preventionTips: string[];

  /** Related error types that often occur together */
  relatedErrors: string[];

  /** Path to the solution markdown file */
  solutionFile: string;

  /**
   * Whether this solution is eligible for AI context injection.
   * True if confidence >= CONFIDENCE_THRESHOLD.
   */
  eligibleForInjection: boolean;

  /** Success rate from learning pipeline (0-1, null if not enough data) */
  successRate: number | null;
}

/**
 * Options for solution matching.
 */
export interface SolutionMatcherOptions {
  /** Maximum number of solutions to return */
  limit?: number;

  /** Minimum confidence to include a solution */
  minConfidence?: number;

  /** Whether to apply success rate boosts from learning data */
  applySuccessBoost?: boolean;
}

// =============================================================================
// Analysis Result Types
// =============================================================================

/**
 * Complete result of analyzing a failed build.
 */
export interface BuildAnalysisResult {
  /** Build ID that was analyzed */
  buildId: string;

  /** Project ID the build belongs to */
  projectId: string;

  /** When the analysis was performed */
  analyzedAt: Date;

  /** All errors extracted from build logs */
  extractedErrors: ExtractedError[];

  /** Solutions matched against the knowledge base, sorted by confidence */
  matchedSolutions: MatchedSolution[];

  /**
   * Top solution (highest confidence).
   * Null if no solutions matched above MIN_DISPLAY_CONFIDENCE.
   */
  topSolution: MatchedSolution | null;

  /**
   * Overall confidence score (0-100).
   * Average of matched solution confidences, or 0 if no matches.
   */
  confidenceScore: number;

  /** Pattern IDs that matched errors */
  patternsMatched: string[];

  /** Suggested action message for UI display */
  suggestedAction: string;

  /** Whether any solution is eligible for AI injection */
  hasInjectableSolution: boolean;

  /** Analysis duration in milliseconds */
  analysisDuration: number;
}

/**
 * Summarized analysis for SSE streaming.
 * Lighter than full BuildAnalysisResult for network efficiency.
 */
export interface BuildAnalysisSummary {
  /** Build ID */
  buildId: string;

  /** Number of errors found */
  errorCount: number;

  /** Number of solutions matched */
  solutionCount: number;

  /** Top solution ID and confidence (if any) */
  topSolution: {
    solutionId: string;
    title: string;
    confidence: number;
  } | null;

  /** Overall confidence (0-100) */
  confidenceScore: number;

  /** Suggested action for user */
  suggestedAction: string;

  /** Whether AI injection is available */
  hasInjectableSolution: boolean;
}

// =============================================================================
// Knowledge Base Types
// =============================================================================

/**
 * Entry in the search index (from search_index.json).
 */
export interface SearchIndexEntry {
  /** Unique ID (e.g., "gdscript/parse-error") */
  id: string;

  /** Category this error belongs to */
  category: ErrorCategory;

  /** Specific error type */
  errorType: string;

  /** Human-readable name */
  name: string;

  /** Regex patterns to match this error */
  patterns: string[];

  /** Keywords for fuzzy matching */
  keywords: string[];

  /** Path to the solution markdown file */
  solutionFile: string;

  /** Error severity */
  severity: ErrorSeverity;

  /** Weight multiplier for confidence calculation */
  confidenceWeight: number;

  /** Common causes of this error */
  commonCauses: string[];

  /** Success count from learning (updated by learning service) */
  successCount: number;

  /** Attempt count from learning (updated by learning service) */
  attemptCount: number;
}

/**
 * Error category definition from taxonomy.json.
 */
export interface TaxonomyCategory {
  /** Category ID */
  id: string;

  /** Display name */
  displayName: string;

  /** Description */
  description: string;

  /** Default severity for errors in this category */
  severity: ErrorSeverity;

  /** Map of error type ID to error definition */
  errors: Record<string, TaxonomyError>;
}

/**
 * Error definition in taxonomy.
 */
export interface TaxonomyError {
  /** Error ID (e.g., "gdscript/parse-error") */
  id: string;

  /** Display name */
  displayName: string;

  /** Path to solution file */
  file: string;

  /** Patterns to match */
  patterns: string[];

  /** Severity level */
  severity: ErrorSeverity;
}

/**
 * Full taxonomy structure.
 */
export interface Taxonomy {
  /** Schema version */
  version: string;

  /** Description */
  description: string;

  /** Categories map */
  categories: Record<string, TaxonomyCategory>;

  /** Metadata */
  metadata: {
    totalCategories: number;
    totalErrors: number;
    lastUpdated: string;
    godotVersion: string;
  };
}

// =============================================================================
// Learning Pipeline Types
// =============================================================================

/**
 * Solution usage tracking record.
 * Used by the learning pipeline to track effectiveness.
 */
export interface SolutionUsageRecord {
  /** Unique record ID */
  id: string;

  /** Solution that was suggested */
  solutionId: string;

  /** Build analysis that suggested this solution */
  buildAnalysisId: string;

  /** Project where this occurred */
  projectId: string;

  /** Whether the user attempted to apply this solution */
  wasAttempted: boolean;

  /** Whether the fix was successful (next build passed) */
  wasSuccessful: boolean | null;

  /** Description of the fix (if captured) */
  fixDescription: string | null;

  /** Git diff of changes (if captured) */
  fixDiff: string | null;

  /** When the usage was recorded */
  createdAt: Date;

  /** When the solution was applied (if applicable) */
  contributedAt: Date | null;
}

/**
 * Learning statistics for a solution.
 */
export interface SolutionStats {
  /** Solution ID */
  solutionId: string;

  /** Total times this solution was suggested */
  suggestedCount: number;

  /** Times user attempted the solution */
  attemptedCount: number;

  /** Times the solution led to a successful build */
  successCount: number;

  /** Success rate (successCount / attemptedCount) */
  successRate: number | null;

  /** Current confidence boost from learning */
  boostMultiplier: number;
}

// =============================================================================
// Service Types
// =============================================================================

/**
 * Configuration for the build analyzer service.
 */
export interface BuildAnalyzerConfig {
  /** Path to the knowledge base directory */
  knowledgeBasePath: string;

  /** Confidence threshold for AI injection */
  confidenceThreshold: number;

  /** Minimum confidence to display solutions */
  minDisplayConfidence: number;

  /** Maximum solutions to return */
  maxSolutions: number;

  /** Whether to apply success rate boosts */
  applySuccessBoosts: boolean;

  /** Number of context lines around errors */
  errorContextLines: number;
}

/**
 * Default configuration values.
 */
export const DEFAULT_ANALYZER_CONFIG: BuildAnalyzerConfig = {
  knowledgeBasePath: "resources/build-error-knowledge",
  confidenceThreshold: CONFIDENCE_THRESHOLD,
  minDisplayConfidence: MIN_DISPLAY_CONFIDENCE,
  maxSolutions: 5,
  applySuccessBoosts: true,
  errorContextLines: 3,
};

// =============================================================================
// API Response Types
// =============================================================================

/**
 * Response from GET /api/build/[buildId]/analysis
 */
export interface AnalysisApiResponse {
  /** Whether analysis exists */
  found: boolean;

  /** The analysis result (if found) */
  analysis: BuildAnalysisResult | null;

  /** Error message (if not found or error) */
  error?: string;
}

/**
 * Request body for POST /api/build/[buildId]/solution-feedback
 */
export interface SolutionFeedbackRequest {
  /** Solution that was used */
  solutionId: string;

  /** Whether the fix was successful */
  wasSuccessful: boolean;

  /** Optional description of the fix */
  fixDescription?: string;

  /** Optional diff of changes */
  fixDiff?: string;
}

/**
 * Response from POST /api/build/[buildId]/solution-feedback
 */
export interface SolutionFeedbackResponse {
  /** Whether feedback was recorded */
  success: boolean;

  /** Usage record ID */
  usageId?: string;

  /** Error message (if failed) */
  error?: string;
}

// =============================================================================
// SSE Event Types
// =============================================================================

/**
 * Analysis event for SSE streaming.
 * Sent when build analysis completes.
 */
export interface AnalysisSSEEvent {
  /** Event type */
  type: "analysis";

  /** Build ID */
  buildId: string;

  /** Analysis summary (lighter than full result) */
  analysis: BuildAnalysisSummary;

  /** Timestamp */
  timestamp: Date;
}
