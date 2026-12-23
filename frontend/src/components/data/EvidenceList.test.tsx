import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EvidenceList } from "./EvidenceList";
import { FixLadder } from "../status/FixLadder";
import { Unavailable } from "../ui/Unavailable";
import { BACKEND_TRUST, trustLevel } from "@/lib/domain/trust";
import type { Evidence, EvidenceKind } from "@/lib/domain/types";

function ev(kind: EvidenceKind, id: string, summary: string): Evidence {
  return { id, runId: "run_x", subjectType: "attempt", subjectId: "att_1", kind, origin: "live", source: "src-" + kind, summary, payload: {},
    sha256: "a".repeat(64), recordedBy: "nightops-host", createdAt: "2026-12-22T05:48:04.148Z", trust: BACKEND_TRUST[kind], trustLevel: trustLevel(BACKEND_TRUST[kind]) };
}

describe("evidence and trust rendering", () => {
  const html = renderToStaticMarkup(<EvidenceList evidence={[ev("ai_claim", "ev_claim", "all tests pass"), ev("test_result", "ev_test", "7/7 passed")]} />);

  it("renders each record's id, source and trust", () => {
    expect(html).toContain("ev_claim");
    expect(html).toContain("ev_test");
    expect(html).toContain("src-ai_claim");
    expect(html).toContain("CLAIM · UNVERIFIED");
    expect(html).toContain("OBSERVED");
  });

  it("presents an AI claim as something the model said, not a fact", () => {
    expect(html).toContain("Model says: all tests pass");
    expect(html).toContain('title="claim (unverified model output)"');
  });

  it("renders unreached ladder rungs as lacking evidence and a rejected fix as rejected", () => {
    const l = { aiGenerated: { value: false, evidenceIds: [] }, containerExecuted: { value: true, evidenceIds: ["ev_c"] }, testsPassed: { value: false, evidenceIds: [] }, sonarConfirmed: { value: false, evidenceIds: [] }, humanApproved: { value: false, evidenceIds: [] } };
    const out = renderToStaticMarkup(<FixLadder ladder={l} fixStatus="rejected" variant="full" />);
    expect(out).toContain("ev_c");
    expect(out.match(/no supporting evidence/g)).toHaveLength(4);
    expect(out).toContain("Rejected");
    expect(out).not.toMatch(/merged/i);
  });

  it("marks missing values as unavailable", () => {
    expect(renderToStaticMarkup(<Unavailable reason="not reported by the backend" />)).toContain("UNAVAILABLE");
  });
});
