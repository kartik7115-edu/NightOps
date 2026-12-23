import { cx } from "./cx";

export function Panel({ className, children, as: Tag = "section", ...rest }: React.HTMLAttributes<HTMLElement> & { as?: "section" | "div" | "article" | "aside" }) {
  return (
    <Tag className={cx("rounded-lg border border-line bg-surface", className)} {...rest}>
      {children}
    </Tag>
  );
}

export function PanelHeader({ title, meta, action, className }: { title: React.ReactNode; meta?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cx("flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1", className)}>
      <h2 className="text-sm font-semibold">
        {title}
        {meta ? <span className="ml-2 text-xs font-normal text-ink-3">{meta}</span> : null}
      </h2>
      {action}
    </div>
  );
}
