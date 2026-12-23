import Link from "next/link";

/** Consistent page heading: optional breadcrumb, title row with status, meta line and actions. */
export function PageHeader({ crumbs, title, titleMono, status, meta, actions }: {
  crumbs?: { href: string; label: string }[];
  title: React.ReactNode;
  titleMono?: boolean;
  status?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-col gap-2 border-b border-line-soft pb-5">
      {crumbs?.length ? (
        <nav aria-label="Breadcrumb" className="font-mono text-xs text-ink-3">
          {crumbs.map((c) => (
            <span key={c.href}>
              <Link href={c.href} className="text-ink-2 hover:text-ink">{c.label}</Link>
              <span className="px-1.5 text-ink-4">/</span>
            </span>
          ))}
          <span>{typeof title === "string" ? title : null}</span>
        </nav>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className={titleMono ? "font-mono text-2xl font-medium tracking-[-0.02em]" : "text-xl font-semibold tracking-[-0.01em]"}>{title}</h1>
          {status}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {meta ? <div className="text-[13px] text-ink-2">{meta}</div> : null}
    </header>
  );
}
