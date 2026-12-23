import type { IssueType, Severity, SonarIssue, SonarStatus } from "@/lib/domain/types";
import { languageOf } from "@/lib/domain/trust";

/**
 * SonarQube issues of the sanitized Workshop360 repository (mock data).
 * Field names follow the backend SonarIssue model (`rule`, `filePath`, `component`).
 * Rule keys are real SonarQube rule keys; issue keys, files and lines are illustrative.
 */
const FETCHED = "2026-12-21T19:25:00.000Z";
function issue(key: string, rule: string, message: string, filePath: string, line: number | null, severity: Severity, type: IssueType = "CODE_SMELL", extra: Partial<SonarIssue> = {}): SonarIssue {
  return {
    key, repositoryId: "repo_workshop360_sanitized", rule, severity, type, message,
    component: `workshop360-sanitized:${filePath}`, filePath, line, effortMinutes: extra.effortMinutes ?? null,
    status: (extra.status ?? "OPEN") as SonarStatus, tags: extra.tags ?? [], origin: "fixture", fetchedAt: FETCHED,
    language: languageOf(rule),
  };
}

export const ISSUES: SonarIssue[] = [
  // batch bat_w360_1221 (Mon 21 Dec)
  issue("iss-a1f0", "python:S1854", "Remove this useless assignment to local variable \"total\".", "api/app/services/billing.py", 88, "MAJOR", "CODE_SMELL", { effortMinutes: 5 }),
  issue("iss-b2c4", "typescript:S3358", "Extract this nested ternary operation into an independent statement.", "web/lib/formatters/status.ts", 23, "MAJOR", "CODE_SMELL", { effortMinutes: 5 }),
  issue("iss-c3d9", "javascript:S6679", "Use 'Number.isNaN()' to check for 'NaN' value", "web/public/legacy/price-widget.js", 41, "MAJOR", "CODE_SMELL", { effortMinutes: 5 }),
  // batch bat_w360_1222 (Tue 22 Dec)
  issue("iss-d4e2", "python:S3776", "Refactor this function to reduce its Cognitive Complexity from 31 to the 15 allowed.", "api/app/services/scheduling.py", 142, "CRITICAL", "CODE_SMELL", { effortMinutes: 21 }),
  issue("iss-e5a7", "typescript:S6544", "Expected non-Promise value in a boolean conditional.", "web/app/(dashboard)/jobs/page.tsx", 57, "MAJOR", "BUG", { effortMinutes: 10 }),
  issue("iss-f6b1", "javascript:S7773", "Prefer `Number.parseInt` over `parseInt`.", "web/public/legacy/stock-widget.js", 19, "MINOR", "CODE_SMELL", { effortMinutes: 2 }),
  // not scheduled
  issue("iss-g7c8", "python:S5754", "Specify an exception class to catch or reraise the exception.", "api/app/inventory/sync.py", 77, "CRITICAL", "CODE_SMELL"),
  issue("iss-h8d3", "python:S4790", "Make sure this weak hash algorithm is not used in a sensitive context here.", "api/app/integrations/webhooks.py", 30, "CRITICAL", "SECURITY_HOTSPOT"),
  issue("iss-i9e4", "typescript:S1186", "Add a nested comment explaining why this function is empty or complete the implementation.", "web/components/ui/Modal.tsx", 61, "CRITICAL"),
  issue("iss-j0f5", "javascript:S1534", "Duplicate name 'standard'.", "web/public/legacy/shipping-rates.js", 12, "MAJOR", "BUG"),
  issue("iss-k1a6", "typescript:S6582", "Prefer using an optional chain expression instead, as it's more concise and easier to read.", "web/components/customers/CustomerLookup.tsx", 48, "MINOR"),
  issue("iss-l2b7", "python:S1172", "Remove the unused function parameter \"request\".", "api/app/routers/health.py", 12, "MAJOR"),
  issue("iss-m3c8", "javascript:S2068", "Review this potentially hard-coded password.", "web/scripts/seed-demo.js", 8, "BLOCKER", "SECURITY_HOTSPOT"),
  issue("iss-n4d9", "python:S6903", "Don't use \"datetime.datetime.utcnow\" to create this datetime object.", "api/app/workorders/sla.py", 23, "MAJOR", "BUG"),
];

export const ISSUE_BY_KEY: Record<string, SonarIssue> = Object.fromEntries(ISSUES.map((i) => [i.key, i]));
