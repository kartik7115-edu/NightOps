import { describe, expect, it } from "vitest";
import { FIX_LABEL, fixAtLeast, fixStatement, highestRung, rungHolds } from "./ladder";
import { PR_LABEL, presentRun } from "./status";
import { BACKEND_TRUST, languageOf, trustLevel } from "./trust";
import { EVIDENCE_KINDS, FIX_STATUSES, type VerificationLadder } from "./types";

const ladder = (over: Partial<VerificationLadder> = {}): VerificationLadder => ({
  aiGenerated: { value: true, evidenceIds: ["ev_1"] },
  containerExecuted: { value: true, evidenceIds: ["ev_2"] },
  testsPassed: { value: true, evidenceIds: ["ev_3"] },
  sonarConfirmed: { value: false, evidenceIds: [] },
  humanApproved: { value: false, evidenceIds: [] },
  ...over,
});

describe("verification ladder", () => {
  it("uses the backend fix statuses and has no merged state", () => {
    expect(FIX_STATUSES).toEqual(["none", "generated", "tests_passed", "sonar_verified", "human_approved", "rejected"]);
    expect(Object.keys(FIX_LABEL)).not.toContain("merged");
    expect(Object.keys(PR_LABEL)).not.toContain("merged");
  });

  it("shows a rung as reached only with evidence ids", () => {
    expect(rungHolds(ladder(), "testsPassed")).toBe(true);
    expect(rungHolds(ladder({ sonarConfirmed: { value: true, evidenceIds: [] } }), "sonarConfirmed")).toBe(false);
    expect(highestRung(ladder())).toBe("testsPassed");
    expect(highestRung(ladder({ aiGenerated: { value: false, evidenceIds: [] } }))).toBeNull();
  });

  it("never calls a fix verified below sonar_verified", () => {
    for (const s of ["none", "generated", "tests_passed", "rejected"] as const) {
      expect(fixStatement(s).toLowerCase()).not.toMatch(/^(sonarqube-)?verified|human-approved/);
    }
    expect(fixStatement("tests_passed")).toContain("not SonarQube-verified");
    expect(fixAtLeast("rejected", "generated")).toBe(false);
    expect(fixAtLeast("sonar_verified", "tests_passed")).toBe(true);
  });

  it("separates the presentation state from the backend lifecycle", () => {
    expect(presentRun({ status: "needs_review", fixStatus: "sonar_verified" })).toEqual({ label: "VERIFIED · AWAITING REVIEW", as: "needs_review" });
    expect(presentRun({ status: "needs_review", fixStatus: "tests_passed" }).label).toBe("AWAITING REVIEW");
    expect(presentRun({ status: "running", fixStatus: "tests_passed" }, { waitingForScan: true }).label).toBe("WAITING FOR SONAR SCAN");
    expect(presentRun({ status: "failed", fixStatus: "rejected" }).label).toBe("REJECTED");
    expect(presentRun({ status: "succeeded", fixStatus: "human_approved" }).label).toBe("HUMAN-APPROVED");
  });

  it("labels PR proposals as dry-run unless created on GitHub", () => {
    expect(PR_LABEL.proposed).toContain("DRY-RUN");
    expect(PR_LABEL.approved_for_creation).toContain("NOT CREATED");
  });
});

describe("trust", () => {
  it("maps every backend trust label to a level", () => {
    const levels = Object.fromEntries(EVIDENCE_KINDS.map((k) => [k, trustLevel(BACKEND_TRUST[k])]));
    expect(levels).toEqual({
      ai_claim: "claim", container_execution: "observed", test_result: "observed", sonar_verification: "observed",
      human_decision: "authoritative", reconciliation: "derived", system_observation: "observed",
    });
  });
  it("never upgrades an unknown or missing label", () => {
    expect(trustLevel(null)).toBe("unknown");
    expect(trustLevel("verified (trust me)")).toBe("unknown");
  });
  it("recognises JavaScript rules", () => {
    expect(languageOf("javascript:S7773")).toBe("javascript");
  });
});
