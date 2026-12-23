"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";

/**
 * Client-side record of simulated human actions in mock mode.
 * Lives in memory for this browser tab only. It never reaches a journal,
 * backend, GitHub or SonarQube, and the UI must say so wherever it is shown.
 */
export interface SimulatedAction {
  targetId: string;
  action: string;
  note: string;
  at: string; // browser clock, ISO
}

interface Store {
  actions: Record<string, SimulatedAction>;
  record: (a: Omit<SimulatedAction, "at">) => void;
  undo: (targetId: string) => void;
}

const Ctx = createContext<Store | null>(null);

export function SimulatedActionsProvider({ children }: { children: React.ReactNode }) {
  const [actions, setActions] = useState<Record<string, SimulatedAction>>({});
  const record = useCallback((a: Omit<SimulatedAction, "at">) => {
    setActions((prev) => ({ ...prev, [a.targetId]: { ...a, at: new Date().toISOString() } }));
  }, []);
  const undo = useCallback((targetId: string) => {
    setActions((prev) => {
      const next = { ...prev };
      delete next[targetId];
      return next;
    });
  }, []);
  const value = useMemo(() => ({ actions, record, undo }), [actions, record, undo]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSimulatedActions(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSimulatedActions must be used inside SimulatedActionsProvider");
  return s;
}

export function SimulatedNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-md border border-dashed border-[#4a5487] px-2.5 py-1.5 text-[11px] leading-snug text-accent-ink">
      {children}
    </p>
  );
}
