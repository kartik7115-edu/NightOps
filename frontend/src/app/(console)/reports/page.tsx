import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { PageHeader } from "@/components/shell/PageHeader";
import { Unavailable } from "@/components/ui/Unavailable";

export const metadata: Metadata = { title: "Reports" };

export default async function ReportsIndex() {
  return withBackend(() => ReportsIndexView());
}

async function ReportsIndexView() {
  const api = await getApi();
  const latest = (await api.listReports()).find((r) => r.batchId);
  if (latest?.batchId) redirect(`/reports/${latest.batchId}`);
  return (
    <>
      <PageHeader title="Reports" />
      <Unavailable reason="no batch Morning Report has been generated yet. A report is built from persisted records after a batch runs." />
    </>
  );
}
