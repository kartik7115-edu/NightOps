export function Provenance({ children }: { children: React.ReactNode }) {
  return <p className="mt-2 font-mono text-[11px] text-ink-3">Source: {children}</p>;
}
