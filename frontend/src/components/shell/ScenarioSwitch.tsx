"use client";

import { useTransition } from "react";
import { setMockScenario } from "@/app/actions";

export function ScenarioSwitch({ current, options }: { current: string; options: { id: string; label: string }[] }) {
  const [pending, start] = useTransition();
  return (
    <label className="flex items-center gap-2" title="Mock data scenario. Nothing shown is live.">
      <span className="inline-flex h-6 items-center rounded border border-dashed border-[#4a5487] px-2 font-mono text-[11px] font-medium tracking-[0.04em] text-accent-soft">
        SIMULATED DATA
      </span>
      <span className="sr-only">Mock scenario</span>
      <select
        value={current}
        disabled={pending}
        onChange={(e) => start(() => setMockScenario(e.target.value))}
        className="h-6 rounded border border-line bg-surface px-1.5 font-mono text-[11px] text-ink-2 hover:border-line-strong"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}
