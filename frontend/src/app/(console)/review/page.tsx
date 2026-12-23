import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { PageHeader } from "@/components/shell/PageHeader";
import { ReviewList, type ReviewRow } from "./ReviewList";

export const metadata: Metadata = { title: "Review" };

export default async function ReviewPage() {
  return withBackend(() => ReviewPageView());
}

async function ReviewPageView() {
  const api = await getApi();
  const [items, ctx] = await Promise.all([api.listReviewItems(), api.getContext()]);
  const details = await Promise.all([...new Set(items.map((i) => i.runId))].map((id) => api.getRun(id)));
  const rows: ReviewRow[] = items.map((item) => {
    const d = details.find((x) => x?.run.id === item.runId) ?? null;
    return { item, rule: d?.issue?.rule ?? null, file: d?.issue ? `${d.issue.filePath}:${d.issue.line ?? "?"}` : null, ladder: d?.verificationLadder ?? null, fixStatus: d?.run.fixStatus ?? null,
      pr: item.type === "pull_request" ? d?.pullRequests.find((p) => p.id === item.pullRequestId) ?? null : null };
  });
  return (
    <>
      <PageHeader title="Review" meta="Everything in the backend review queue: runs needing review, indeterminate or blocked runs, and dry-run PR proposals." />
      <ReviewList rows={rows} simulated={ctx.dataSource === "mock"} />
    </>
  );
}
