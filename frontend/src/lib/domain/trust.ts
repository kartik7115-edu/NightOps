import type { EvidenceKind, Language, TrustLevel } from "./types";

/** Backend trust labels (nightops/src/services/runs.js TRUST), verbatim. */
export const BACKEND_TRUST: Record<EvidenceKind, string> = {
  ai_claim: "claim (unverified model output)",
  container_execution: "observed (hardened container)",
  test_result: "observed (tests in container)",
  sonar_verification: "observed (SonarQube analysis)",
  human_decision: "authoritative (human)",
  reconciliation: "derived (systems of record)",
  system_observation: "observed (orchestrator)",
};

/** Reads the level from the label's first word; anything unrecognised is "unknown", never upgraded. */
export function trustLevel(label: string | null | undefined): TrustLevel {
  const head = (label ?? "").trim().split(/[\s(]/)[0]?.toLowerCase();
  return head === "claim" || head === "observed" || head === "derived" || head === "authoritative" ? head : "unknown";
}

export const KIND_LABEL: Record<EvidenceKind, string> = {
  ai_claim: "AI claim",
  container_execution: "Container execution",
  test_result: "Test result",
  sonar_verification: "SonarQube verification",
  human_decision: "Human decision",
  reconciliation: "Recovery reconciliation",
  system_observation: "System observation",
};

export const TRUST_TONE: Record<TrustLevel, { chip: string; paperChip: string; label: string }> = {
  claim: { chip: "text-review-ink border border-dashed border-review/60", paperChip: "text-paper-review border border-dashed border-paper-review/60", label: "CLAIM · UNVERIFIED" },
  observed: { chip: "text-ok-ink bg-ok/12", paperChip: "text-paper-ok bg-[#dcefe3]", label: "OBSERVED" },
  derived: { chip: "text-accent-ink bg-accent/12", paperChip: "text-paper-link bg-[#e3e6fb]", label: "DERIVED" },
  authoritative: { chip: "text-ink bg-raised border border-line-strong", paperChip: "text-paper-ink bg-[#e4e5e0]", label: "HUMAN" },
  unknown: { chip: "text-ink-3 border border-line-strong", paperChip: "text-paper-ink-3 border border-paper-line", label: "TRUST UNKNOWN" },
};

/** Language from the SonarQube rule repository prefix (e.g. "javascript:S6679"). */
export function languageOf(rule: string): Language {
  const p = rule.split(":")[0]?.toLowerCase();
  if (p === "python" || p === "py") return "python";
  if (p === "typescript" || p === "ts") return "typescript";
  if (p === "javascript" || p === "js") return "javascript";
  return "unknown";
}

export const LANGUAGE_LABEL: Record<Language, string> = {
  python: "Python",
  typescript: "TypeScript",
  javascript: "JavaScript",
  unknown: "Unknown language",
};
export const LANGUAGE_SHORT: Record<Language, string> = { python: "py", typescript: "ts", javascript: "js", unknown: "?" };
