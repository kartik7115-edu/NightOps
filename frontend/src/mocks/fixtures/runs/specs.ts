import type { RunSpec } from "./build";

/**
 * Mock execution records for two overnight batches on the sanitized Workshop360 repository.
 * Times are IST wall-clock. Nothing here was executed; these are fixtures.
 */

// ── Batch bat_w360_1221 · night of Sun 20 → Mon 21 Dec · completed ────────────────────
const D1 = "2026-12-21";

export const RUN_A: RunSpec = {
  id: "run_w360a1f0aa01", issueKey: "iss-a1f0", date: D1, created: "00:55:10",
  stages: {
    investigate: ["succeeded", "01:00:20", "01:00:34"], plan: ["succeeded", "01:00:34", "01:00:36"],
    develop: ["succeeded", "01:00:36", "01:02:01"], test: ["succeeded", "01:02:02", "01:02:48"],
    verify: ["succeeded", "01:02:50", "01:11:32"], pull_request: ["succeeded", "01:11:33", "01:11:40"], review: ["succeeded", "01:11:40", "09:42:05"],
  },
  develop: { start: "01:00:36", end: "01:02:01", status: "succeeded", providerRequests: 3, claim: "Removed the dead assignment to total; behaviour unchanged.", changedFiles: ["api/app/services/billing.py"],
    patch: "--- a/api/app/services/billing.py\n+++ b/api/app/services/billing.py\n@@ -86,7 +86,6 @@\n     discount = _discount_for(lines)\n \n-    total = subtotal - discount\n     total = (subtotal - discount) * (1 + tax)\n     return total.quantize(CENT)" },
  test: { start: "01:02:02", end: "01:02:48", total: 184, passed: 184 },
  scan: { requestedAt: "01:02:50", projectVersion: "3f9a1c7e", foundAt: "01:11:32", analysisId: "a7c1d2e4-1f30-4a5b-9e21-0c4d8b7f6a10", resolved: true, newIssues: 0 },
  pr: { at: "01:11:40", title: "fix: Remove this useless assignment to local variable \"total\". (python:S1854)", branch: "nightops/iss-a1f0-w360a1f0", status: "approved_for_creation" },
  decisions: [
    { decision: "approve", at: "09:42:05", actor: "night-desk (operator)", reason: "Dead store only; diff and tests reviewed." },
    { decision: "approve", at: "09:43:10", actor: "night-desk (operator)", reason: "Approve the PR proposal for creation.", subjectType: "pr" },
  ],
  status: "succeeded", statusReason: "approved by a human", fixStatus: "human_approved",
};

export const RUN_B: RunSpec = {
  id: "run_w360b2c4bb02", issueKey: "iss-b2c4", date: D1, created: "00:55:10",
  stages: {
    investigate: ["succeeded", "01:11:45", "01:11:58"], plan: ["succeeded", "01:11:58", "01:12:00"],
    develop: ["succeeded", "01:12:00", "01:13:52"], test: ["succeeded", "01:13:53", "01:14:41"],
    verify: ["succeeded", "01:14:43", "01:22:10"], pull_request: ["succeeded", "01:22:11", "01:22:18"], review: ["failed", "01:22:18", "09:50:31"],
  },
  develop: { start: "01:12:00", end: "01:13:52", status: "succeeded", providerRequests: 4, claim: "Replaced the nested ternary with an early return. Readability improved.", changedFiles: ["web/lib/formatters/status.ts"],
    patch: "--- a/web/lib/formatters/status.ts\n+++ b/web/lib/formatters/status.ts\n@@ -21,5 +21,8 @@\n-  return job.closedAt\n-    ? job.invoiced ? \"Closed · invoiced\" : \"Closed\"\n-    : \"Open\";\n+  if (!job.closedAt) {\n+    return \"Open\";\n+  }\n+  return job.invoiced ? \"Closed · invoiced\" : \"Closed\";" },
  test: { start: "01:13:53", end: "01:14:41", total: 212, passed: 212 },
  scan: { requestedAt: "01:14:43", projectVersion: "8be20d41", foundAt: "01:22:10", analysisId: "c19e5b70-2d44-4c1a-8f02-55a6e1b9d3c7", resolved: true, newIssues: 0 },
  pr: { at: "01:22:18", title: "fix: Extract this nested ternary operation into an independent statement. (typescript:S3358)", branch: "nightops/iss-b2c4-w360b2c4", status: "rejected" },
  decisions: [{ decision: "reject", at: "09:50:31", actor: "night-desk (operator)", reason: "Correct, but we want a lookup table here instead of branching." }],
  status: "failed", statusReason: "rejected by a human", fixStatus: "rejected",
};

export const RUN_C: RunSpec = {
  id: "run_w360c3d9cc03", issueKey: "iss-c3d9", date: D1, created: "00:55:10",
  stages: {
    investigate: ["succeeded", "01:22:25", "01:22:37"], plan: ["succeeded", "01:22:37", "01:22:39"],
    develop: ["succeeded", "01:22:39", "01:24:15"], test: ["failed", "01:24:16", "01:25:02"],
  },
  develop: { start: "01:22:39", end: "01:24:15", status: "succeeded", providerRequests: 3, claim: "Replaced x !== x with Number.isNaN(x). All tests should pass.", changedFiles: ["web/public/legacy/price-widget.js"],
    patch: "--- a/web/public/legacy/price-widget.js\n+++ b/web/public/legacy/price-widget.js\n@@ -41,1 +41,1 @@\n-  if (price !== price) return fallback;\n+  if (Number.isNaN(price)) return fallback;" },
  test: { start: "01:24:16", end: "01:25:02", total: 7, passed: 6 },
  status: "failed", statusReason: "tests failed in the hardened container (6/7)", fixStatus: "rejected",
};

// ── Batch bat_w360_1222 · night of Mon 21 → Tue 22 Dec ────────────────────────────────
const D2 = "2026-12-22";

export const RUN_D: RunSpec = {
  id: "run_w360d4e2dd04", issueKey: "iss-d4e2", date: D2, created: "00:58:00",
  stages: {
    investigate: ["succeeded", "01:00:20", "01:00:40"], plan: ["succeeded", "01:00:40", "01:00:42"],
    develop: ["succeeded", "01:00:42", "01:03:55"], test: ["succeeded", "01:03:56", "01:04:50"],
    verify: ["succeeded", "01:04:52", "01:18:05"], pull_request: ["succeeded", "01:18:06", "01:18:20"], review: ["needs_review", "01:18:20"],
  },
  develop: { start: "01:00:42", end: "01:03:55", status: "succeeded", providerRequests: 5, claim: "Extracted _first_available() and _fits(); complexity is now 11. Allocation order is unchanged.", changedFiles: ["api/app/services/scheduling.py"],
    patch: "--- a/api/app/services/scheduling.py\n+++ b/api/app/services/scheduling.py\n@@ -142,12 +142,14 @@\n def allocate_slots(jobs, techs, week):\n     allocation = Allocation(week)\n     for job in sorted(jobs, key=lambda j: (j.priority, j.due_at)):\n-        for tech in techs:\n-            if job.skill not in tech.skills:\n-                continue\n-            if any(s.overlaps(job.window) for s in allocation.shifts_for(tech)):\n+        tech = _first_available(job, techs, allocation)\n+        if tech is not None:\n+            allocation.assign(job, tech)\n+    return allocation\n+\n+def _first_available(job, techs, allocation):\n+    for tech in techs:\n+        if job.skill in tech.skills and _fits(job, tech, allocation):\n+            return tech\n+    return None" },
  test: { start: "01:03:56", end: "01:04:50", total: 184, passed: 184 },
  scan: { requestedAt: "01:04:52", projectVersion: "51be0d77", foundAt: "01:18:05", analysisId: "6c738c14-d566-4981-85c9-9097fef4ccdd", resolved: true, newIssues: 0 },
  pr: { at: "01:18:20", title: "fix: Refactor this function to reduce its Cognitive Complexity from 31 to the 15 allowed. (python:S3776)", branch: "nightops/iss-d4e2-w360d4e2", status: "proposed" },
  status: "needs_review", statusReason: "fix passed hardened tests and SonarQube re-analysis; awaiting human review", fixStatus: "sonar_verified",
};

const E_BASE: RunSpec = {
  id: "run_w360e5a7ee05", issueKey: "iss-e5a7", date: D2, created: "00:58:00",
  stages: {
    investigate: ["succeeded", "01:18:40", "01:18:52"], plan: ["succeeded", "01:18:52", "01:18:54"],
    develop: ["succeeded", "01:18:54", "01:21:10"], test: ["succeeded", "01:21:11", "01:22:05"],
    verify: ["running", "01:22:07"],
  },
  develop: { start: "01:18:54", end: "01:21:10", status: "succeeded", providerRequests: 4, claim: "Awaited canBulkAssign() before branching. Bulk actions are now correctly gated.", changedFiles: ["web/app/(dashboard)/jobs/page.tsx"],
    patch: "--- a/web/app/(dashboard)/jobs/page.tsx\n+++ b/web/app/(dashboard)/jobs/page.tsx\n@@ -55,5 +55,6 @@\n   const jobs = await listJobs({ status });\n-  if (canBulkAssign(session)) {\n+  const bulk = await canBulkAssign(session);\n+  if (bulk) {\n     return <JobsTable jobs={jobs} bulk />;" },
  test: { start: "01:21:11", end: "01:22:05", total: 212, passed: 212 },
  scan: { requestedAt: "01:22:07", projectVersion: "e07c3b92" },
  status: "running", statusReason: null, fixStatus: "tests_passed",
};

export const RUN_E_NIGHT: RunSpec = E_BASE;
export const RUN_E_MORNING: RunSpec = {
  ...E_BASE,
  stages: { ...E_BASE.stages, verify: ["failed", "01:22:07", "03:31:40"] },
  scan: { ...E_BASE.scan!, foundAt: "03:31:40", analysisId: "0b7e44a2-91c3-4f6e-a2d8-3f15c0e9b6d1", resolved: true, newIssues: 1 },
  status: "failed", statusReason: "SonarQube re-analysis reported 1 new issue; fix not verified", fixStatus: "rejected",
};

export const RUN_F_NIGHT: RunSpec = {
  id: "run_w360f6b1ff06", issueKey: "iss-f6b1", date: D2, created: "00:58:00",
  stages: {}, status: "queued", statusReason: null, fixStatus: "none",
};
export const RUN_F_MORNING: RunSpec = {
  ...RUN_F_NIGHT,
  stages: { investigate: ["succeeded", "03:32:00", "03:32:14"], plan: ["succeeded", "03:32:14", "03:32:16"], develop: ["indeterminate", "03:32:16"] },
  develop: { start: "03:32:16", status: "indeterminate", lostAt: "03:34:10" },
  status: "indeterminate", statusReason: "supervisor lost contact during develop; effect unknown", fixStatus: "none",
};
