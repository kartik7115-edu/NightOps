"use client";

import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

export default function ErrorState({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <Panel className="mt-6 border-[#4a2427] p-6">
      <h1 className="text-base font-semibold text-fail-ink">Could not load execution data</h1>
      <p className="mt-2 text-ink-2">Nothing shown here is current. The data source returned an error:</p>
      <pre className="mt-3 rounded-md bg-canvas p-3 font-mono text-xs whitespace-pre-wrap text-ink-2">{error.message}</pre>
      <Button className="mt-4" onClick={reset}>Try again</Button>
    </Panel>
  );
}
