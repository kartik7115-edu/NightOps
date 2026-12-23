import type { FixStatus, LadderRung, VerificationLadder } from "./types";
import { LADDER_RUNGS } from "./types";

export const RUNG_LABEL: Record<LadderRung, string> = {
  aiGenerated: "AI-generated change observed",
  containerExecuted: "Executed in hardened container",
  testsPassed: "Tests passed in container",
  sonarConfirmed: "SonarQube-verified",
  humanApproved: "Human-approved",
};

export const FIX_LABEL: Record<FixStatus, string> = {
  none: "No fix",
  generated: "Generated",
  tests_passed: "Tests passed",
  sonar_verified: "SonarQube-verified",
  human_approved: "Human-approved",
  rejected: "Rejected",
};

/** Honest one-line description of a fix status. Nothing below sonar_verified is called verified. */
export function fixStatement(s: FixStatus): string {
  switch (s) {
    case "none": return "No change generated";
    case "generated": return "AI-generated change · not tested";
    case "tests_passed": return "Tests passed in container · not SonarQube-verified";
    case "sonar_verified": return "SonarQube-verified · awaiting human approval";
    case "human_approved": return "Human-approved";
    case "rejected": return "Rejected · no change kept";
  }
}

export const FIX_ORDER: FixStatus[] = ["none", "generated", "tests_passed", "sonar_verified", "human_approved"];
export function fixAtLeast(s: FixStatus, target: FixStatus): boolean {
  if (s === "rejected") return false;
  return FIX_ORDER.indexOf(s) >= FIX_ORDER.indexOf(target);
}

/** Highest rung that holds, in order; stops at the first rung that does not. */
export function highestRung(l: VerificationLadder): LadderRung | null {
  let last: LadderRung | null = null;
  for (const r of LADDER_RUNGS) {
    if (!l[r].value) break;
    last = r;
  }
  return last;
}

/** A rung may only be shown as reached when the backend says so AND cites evidence. */
export function rungHolds(l: VerificationLadder, r: LadderRung): boolean {
  return l[r].value && l[r].evidenceIds.length > 0;
}
