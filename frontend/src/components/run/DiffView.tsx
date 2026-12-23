import { cx } from "../ui/cx";
import { PathText } from "../ui/PathText";

/** Renders a unified diff from an observed_diff evidence payload. */
export function DiffView({ patch, files }: { patch: string; files: string[] }) {
  const lines = patch.split("\n");
  return (
    <figure className="overflow-hidden rounded-md border border-line-soft bg-canvas">
      <figcaption className="border-b border-line-soft px-3 py-1.5 font-mono text-xs text-ink-2">
        {files.map((f, i) => <span key={f}>{i ? " · " : ""}<PathText path={f} /></span>)}
      </figcaption>
      {patch ? (
        <pre className="overflow-x-auto py-1.5 font-mono text-xs leading-relaxed">
          {lines.map((l, i) => (
            <div key={i} className={cx("px-3", l.startsWith("@@") ? "text-accent-ink/80" : l.startsWith("+++") || l.startsWith("---") ? "text-ink-3" : l.startsWith("+") ? "bg-ok/10 text-[#a6e9c3]" : l.startsWith("-") ? "bg-fail/10 text-[#ffb3b5]" : "text-ink-2")}>
              {l || " "}
            </div>
          ))}
        </pre>
      ) : (
        <p className="px-3 py-2 text-xs text-ink-3">The evidence records changed files but no patch text.</p>
      )}
    </figure>
  );
}
