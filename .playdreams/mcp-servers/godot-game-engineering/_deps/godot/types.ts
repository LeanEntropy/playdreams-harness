/**
 * Godot Build Service Types
 * TypeScript interfaces for build queue, worker, and status management
 */

import type { BuildAnalysisSummary } from "./build-analyzer/types";

// Build status matches database enum
export type BuildStatus =
  | "pending"
  | "queued"
  | "building"
  | "completed"
  | "failed"
  | "cancelled";

// Build request from API
export interface BuildRequest {
  projectId: string;
  userId: string;
  priority?: "normal" | "high";
}

// Build job in queue
export interface BuildJob {
  id: string;
  projectId: string;
  userId: string;
  status: BuildStatus;
  priority: "normal" | "high";
  progress: number;
  logs: string[];
  error?: string;
  previewUrl?: string;
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  /** Analysis summary for failed builds (populated by build analyzer) */
  analysis?: BuildAnalysisSummary;
}

// Build result from worker
export interface BuildResult {
  success: boolean;
  buildId: string;
  projectId: string;
  status: BuildStatus;
  previewUrl?: string;
  error?: string;
  logs: string[];
  duration: number; // milliseconds
  artifacts: BuildArtifact[];
  /** Analysis summary for failed builds */
  analysis?: BuildAnalysisSummary;
}

// Build artifact info
export interface BuildArtifact {
  fileName: string;
  filePath: string;
  size: number;
  mimeType: string;
}

// Required web export files
export const REQUIRED_WEB_ARTIFACTS = [
  "index.html",
  "index.js",
  "index.wasm",
  "index.pck",
] as const;

// Godot process output event
export interface GodotProcessEvent {
  type: "stdout" | "stderr" | "exit" | "error";
  data: string;
  timestamp: Date;
}

// Build validation result
export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

// Pre-export validation checks
export interface PreExportValidation extends ValidationResult {
  projectExists: boolean;
  projectGodotExists: boolean;
  godotExecutableValid: boolean;
  exportTemplatesValid: boolean;
}

// Post-export validation checks
export interface PostExportValidation extends ValidationResult {
  indexHtmlExists: boolean;
  indexJsExists: boolean;
  indexWasmExists: boolean;
  indexPckExists: boolean;
  allArtifactsValid: boolean;
}

// Godot configuration
export interface GodotConfig {
  executable: string | null;
  version: string | null;
  exportTemplatesPath: string | null;
  buildTimeout: number;
  exportFormat: string;
  exportFilename: string;
}

// Queue statistics
export interface QueueStats {
  pending: number;
  building: number;
  completed: number;
  failed: number;
  totalProcessed: number;
}

// Build event for SSE streaming
export interface BuildEvent {
  type: "status" | "progress" | "log" | "complete" | "error" | "analysis";
  buildId: string;
  data: {
    status?: BuildStatus;
    progress?: number;
    message?: string;
    previewUrl?: string;
    error?: string;
    /** Analysis summary for failed builds (sent with 'analysis' event type) */
    analysis?: BuildAnalysisSummary;
  };
  timestamp: Date;
}
