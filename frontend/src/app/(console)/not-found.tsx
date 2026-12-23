import Link from "next/link";
import { Panel } from "@/components/ui/Panel";

export default function NotFound() {
  return (
    <Panel className="mt-6 p-8">
      <h1 className="text-lg font-semibold">Not found</h1>
      <p className="mt-2 text-ink-2">No execution record, issue or report exists at this address.</p>
      <Link href="/" className="mt-4 inline-block text-accent-ink hover:text-accent-soft">Back to Overview</Link>
    </Panel>
  );
}
