// @ts-check
// Morning report renderer (Markdown). Claims and observations are labelled so a reader never mistakes one for the other.

export class MarkdownReportRenderer {
  origin = "live";
  render(m) {
    if (m.batchId) return renderBatch(m);
    const L = [];
    L.push(`# NightOps morning report`, "", `Period: ${m.periodStart} → ${m.periodEnd}  `, `Generated: ${m.generatedAt}  `, `Data origin: **${m.origin}**${m.origin !== "live" ? " (contains fixture data — not real results)" : ""}`, "");
    const s = m.summary;
    L.push(`## Summary`, "", `| Runs | Needs review | Succeeded | Failed | Indeterminate | Blocked | Cancelled | Running/queued |`, `|---|---|---|---|---|---|---|---|`,
      `| ${s.total} | ${s.byStatus.needs_review ?? 0} | ${s.byStatus.succeeded ?? 0} | ${s.byStatus.failed ?? 0} | ${s.byStatus.indeterminate ?? 0} | ${s.byStatus.blocked ?? 0} | ${s.byStatus.cancelled ?? 0} | ${(s.byStatus.running ?? 0) + (s.byStatus.queued ?? 0)} |`, "");
    L.push(`Fixes: ${s.fix.tests_passed} passed container tests, ${s.fix.sonar_verified} verified by SonarQube, ${s.fix.human_approved} approved by a human. ` +
      `${s.fix.generated} generated but unverified.`, "");
    if (m.items.some((i) => i.attention)) {
      L.push(`## Needs your attention`, "");
      for (const i of m.items.filter((x) => x.attention)) L.push(`- **${i.issueKey}** (${i.severity ?? "?"}) — run \`${i.runId}\` is **${i.status}**: ${i.attention}`);
      L.push("");
    }
    L.push(`## Runs`, "");
    for (const i of m.items) {
      L.push(`### ${i.issueKey} — ${i.status} (fix: ${i.fixStatus})`, "", `${i.issueMessage ?? ""}`, "");
      if (i.testResult) L.push(`- Tests (observed in hardened container): ${i.testResult.passed}/${i.testResult.total} passed`);
      if (i.verification) L.push(`- SonarQube (observed): issue ${i.verification.issueResolved ? "resolved" : "not resolved"}, ${i.verification.newIssues} new issue(s)`);
      if (i.aiClaim) L.push(`- Model claim (unverified): "${i.aiClaim.slice(0, 280).replace(/\s+/g, " ")}"`);
      if (i.pullRequest) L.push(`- Pull request: ${i.pullRequest.status}${i.pullRequest.url ? ` (${i.pullRequest.url})` : ""}`);
      for (const d of i.decisions) L.push(`- Human decision: ${d.decision} by ${d.actor} — ${d.reason}`);
      L.push("");
    }
    return L.join("\n");
  }
}

const yes = (r) => (r.value ? `**yes** (evidence ${r.evidenceIds.slice(-2).join(", ")})` : "no");
/** Batch Morning Report: every line is derived from persisted records and names its evidence. */
function renderBatch(m) {
  const s = m.summary, L = [];
  L.push(`# NightOps Morning Report — batch \`${m.batchId}\``, "", `Execution window: ${m.periodStart} → ${m.periodEnd} (evidence ${s.firstEvidenceAt ?? "-"} → ${s.lastEvidenceAt ?? "-"})  `,
    `Generated: ${m.generatedAt}${m.previousReportId ? ` (supersedes \`${m.previousReportId}\`, which is kept unchanged)` : ""}  `, `Batch status: **${s.batchStatus}**  `, `Data origin: **${m.origin}**${m.origin !== "live" ? " (FIXTURE — nothing real was executed)" : ""}`, "",
    "Trust labels: *claim* = model output (unverified) · *container* = observed by the hardened launcher · *tests* = parsed from container output · *SonarQube* = re-analysis of the tested tree · *human* = recorded decision.", "",
    "## Summary", "", "| Selected | Processed | Completed | Needs review | Failed | Blocked | SonarQube-confirmed | Dry-run PRs | Retries |", "|---|---|---|---|---|---|---|---|---|",
    `| ${s.selected} | ${s.processed} | ${s.completed} | ${s.needsReview} | ${s.failed} | ${s.blocked} | ${s.sonarConfirmed} | ${s.prProposals} | ${s.retries} |`, "");
  if (s.other.length) L.push(`Other states: ${s.other.join(", ")}`, "");
  const actions = m.items.flatMap((i) => i.requiredActions.filter((a) => a.required).map((a) => ({ i, a })));
  L.push("## Required morning actions", "");
  if (!actions.length) L.push("- none");
  for (const { i, a } of actions) L.push(`- **${i.issueKey}** (\`${i.runId}\`): ${a.kind}${a.command ? ` — \`${a.command}\`` : ""}${a.options ? ` — options: ${a.options.join(" / ")}` : ""}${a.then ? ` — then ${a.then}` : ""}`);
  L.push("");
  for (const i of m.items) {
    L.push(`## ${i.rule} at ${i.location} — ${i.status} (fix: ${i.fixStatus})`, "", `Run \`${i.runId}\` · issue \`${i.issueKey}\` (${i.issueOrigin}, ${i.severity}) · ${i.message}  `, `Created ${i.createdAt} · updated ${i.updatedAt}${i.reason ? ` · ${i.reason}` : ""}`, "");
    if (i.investigation) L.push(`- Investigation (${i.investigation.method}): ${i.investigation.summary} [${i.investigation.evidenceId}]`);
    if (i.fix) L.push(`- Observed change: ${i.fix.changedFiles.join(", ") || "none"}${i.fix.violations.length ? ` — OUT OF PLAN: ${i.fix.violations.join(", ")}` : ""} [${i.fix.evidenceId}]`);
    for (const c of i.aiClaims) L.push(`- *claim* (unverified): "${c.text.replace(/\s+/g, " ").slice(0, 200)}" [${c.evidenceId}]`);
    for (const c of i.containers) L.push(`- *container* ${c.container}: exit ${c.exitCode}, hardened ${c.hardened}${c.counts ? `, ${c.counts.passed}/${c.counts.total}` : ""} [${c.evidenceId}] ${c.at}`);
    for (const t of i.tests) L.push(`- *tests*: ${t.passed}/${t.total} passed${t.passedAll ? "" : " — NOT all passing"} [${t.evidenceId}]`);
    L.push(`- *SonarQube*: ${i.sonar.status}${i.sonar.analysisId ? ` (analysis ${i.sonar.analysisId}, ${i.sonar.newIssues} new)` : ""}${i.sonar.command ? ` — operator scan: \`${i.sonar.command}\`` : ""}${i.sonar.evidenceId ? ` [${i.sonar.evidenceId}]` : ""}`);
    L.push(`- PR: ${i.pullRequest ? `${i.pullRequest.status} — "${i.pullRequest.title}" on \`${i.pullRequest.branch}\` (dry-run, not created on GitHub)` : "none proposed"}`);
    for (const a of i.attempts) L.push(`- Attempt ${a.executor} #${a.attemptNo}: ${a.status}${a.retryDecisionId ? ` (retry authorised by ${a.retryDecisionId})` : ""} ${a.startedAt ?? ""}→${a.endedAt ?? ""}`);
    for (const r of i.recovery) L.push(`- Recovery: ${r.summary} [${r.evidenceId}] ${r.at}`);
    for (const d of i.decisions) L.push(`- *human* ${d.decision} by ${d.actor}: ${d.reason} (${d.at}${d.consumedAt ? `, ${d.consumedBy?.startsWith("voided") ? "voided" : "used"} ${d.consumedAt}` : ""})`);
    if (i.review?.held) L.push(`- **On hold** — nothing continues until a resume/retry decision`);
    if (i.review?.changesRequested && !i.review.followUp) L.push(`- **Changes requested** — waiting for an explicit retry (creates a follow-up run) or reject`);
    if (i.review?.followUp) L.push(`- Superseded by follow-up run \`${i.review.followUp.id}\` (${i.review.followUp.status}, fix: ${i.review.followUp.fixStatus})`);
    L.push(`- Ladder: AI-generated ${yes(i.ladder.aiGenerated)} · container ${yes(i.ladder.containerExecuted)} · tests ${yes(i.ladder.testsPassed)} · SonarQube ${yes(i.ladder.sonarConfirmed)} · human ${yes(i.ladder.humanApproved)}`);
    if (i.risks.length) L.push(`- Risks: ${i.risks.join("; ")}`);
    if (i.fix?.patch) L.push("", "```diff", i.fix.patch, "```");
    L.push("");
  }
  return L.join("\n");
}
