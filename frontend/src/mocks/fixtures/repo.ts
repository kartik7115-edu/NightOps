import type { Repository } from "@/lib/domain/types";

/** Mock data. Shapes follow GET /api/repositories/:id and GET /api/source. */
export const REPO: Repository = {
  id: "repo_workshop360_sanitized",
  name: "workshop360-sanitized",
  provider: "local",
  defaultBranch: "main",
  sonarProjectKey: "workshop360-sanitized",
  language: null, // mixed repository: the backend records no single language
  origin: "fixture",
  codeProvenance: "fixture-sample",
  createdAt: "2026-12-20T18:00:00.000Z",
};

/** Mirrors the backend's approved models (models.js APPROVED_MODELS): primary, then manual fallback. */
export const APPROVED_MODELS = { primary: "gemini-3.5-flash-lite", manualFallback: "gemini-3.1-flash-lite" };
