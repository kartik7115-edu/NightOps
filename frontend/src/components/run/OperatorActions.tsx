import type { OperatorAction } from "@/lib/domain/types";

const TITLE = (a: OperatorAction) => {
  switch (a.kind) {
    case "sonar_scan": return a.waiting ? "OPERATOR SCAN NEEDED · HOST WAITING" : "OPERATOR SCAN NEEDED";
    case "reconcile": return "RECONCILE REQUIRED";
    case "decide": return "DECISION REQUIRED";
    case "held": return "ON HOLD · DECISION REQUIRED";
    case "changes_requested": return "CHANGES REQUESTED · RETRY OR REJECT";
    default: return "IN PROGRESS";
  }
};

/** Operator actions derived by the backend from records. Commands are shown, never run from the UI. */
export function OperatorActions({ actions }: { actions: OperatorAction[] }) {
  const shown = actions.filter((a) => a.kind !== "review");
  if (!shown.length) return null;
  return (
    <ul className="flex flex-col gap-2.5">
      {shown.map((a, i) => (
        <li key={i} className="rounded-md border border-[#4d3f1e] bg-[#16130c] px-3 py-2.5">
          <div className="font-mono text-[11px] font-medium tracking-[0.04em] text-review-ink">
            {TITLE(a)}
          </div>
          {"command" in a ? <pre className="mt-1.5 overflow-x-auto rounded bg-canvas px-2 py-1.5 font-mono text-xs whitespace-pre-wrap break-all text-[#c9ced4]">{a.command}</pre> : null}
          {a.kind === "sonar_scan" ? <p className="mt-1 font-mono text-[11px] text-ink-3">project {a.projectKey} · version {a.projectVersion} · evidence {a.evidenceId}</p> : null}
          {"then" in a && a.then ? <p className="mt-1 text-xs text-[#f0d9a8]">Then: {a.then}</p> : null}
          {a.kind === "in_progress" ? <p className="mt-1 text-xs text-ink-2">{a.note}</p> : null}
          {a.kind === "decide" || a.kind === "changes_requested" ? <p className="mt-1 text-xs text-ink-2">Options: {a.options.join(", ")}{a.reason ? ` · ${a.reason}` : ""}</p> : null}
          {a.kind === "held" ? <p className="mt-1 text-xs text-ink-2">Every continuation is refused until {a.options.join(", ")}.{a.decisionId ? ` Hold decision ${a.decisionId}.` : ""}</p> : null}
        </li>
      ))}
      <li className="text-[11px] text-ink-3">NightOps does not run these commands from the browser.</li>
    </ul>
  );
}
