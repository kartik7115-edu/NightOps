"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, FileText, Inbox, LayoutGrid, ListTree, Settings } from "lucide-react";
import type { Integration } from "@/lib/domain/types";
import { cx } from "../ui/cx";
import { Logo } from "./Logo";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutGrid, match: (p: string) => p === "/" },
  { href: "/review", label: "Review", icon: Inbox, match: (p: string) => p.startsWith("/review") },
  { href: "/runs", label: "Runs", icon: Activity, match: (p: string) => p.startsWith("/runs") },
  { href: "/issues", label: "Issues", icon: ListTree, match: (p: string) => p.startsWith("/issues") },
  { href: "/reports", label: "Reports", icon: FileText, match: (p: string) => p.startsWith("/reports") },
];

const STATE_DOT: Record<Integration["state"], string> = {
  connected: "bg-ok",
  dry_run: "bg-accent",
  unreachable: "bg-fail",
  unknown: "border border-ink-3",
};
const STATE_TEXT: Record<Integration["state"], string> = { connected: "ok", dry_run: "dry-run", unreachable: "down", unknown: "unknown" };

export function Sidebar({ reviewCount, running, integrations }: { reviewCount: number; running: boolean; integrations: Integration[] }) {
  const pathname = usePathname();
  const item = (active: boolean) =>
    cx(
      "flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors",
      active ? "bg-raised text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
    );

  return (
    <nav
      aria-label="Primary"
      className="no-print sticky top-0 z-20 flex flex-col border-b border-line-soft bg-canvas lg:h-dvh lg:w-[232px] lg:shrink-0 lg:border-r lg:border-b-0"
    >
      <div className="flex items-center gap-2.5 px-4 pt-4 pb-3 lg:px-[22px] lg:pt-5 lg:pb-6">
        <Logo />
        <div>
          <div className="text-sm font-semibold tracking-[-0.01em]">NightOps</div>
          <div className="text-[11px] text-ink-3">Tech Debt Night Crew</div>
        </div>
      </div>

      <div className="flex gap-0.5 overflow-x-auto px-3 pb-3 lg:flex-col lg:overflow-visible lg:pb-0">
        {NAV.map(({ href, label, icon: Icon, match }) => {
          const active = match(pathname);
          return (
            <Link key={href} href={href} className={item(active)} aria-current={active ? "page" : undefined}>
              <Icon size={16} strokeWidth={1.5} aria-hidden />
              <span className="flex-1">{label}</span>
              {label === "Review" && reviewCount > 0 ? (
                <span className="rounded bg-review px-1.5 font-mono text-[11px] text-canvas" aria-label={`${reviewCount} items`}>{reviewCount}</span>
              ) : null}
              {label === "Runs" && running ? <span className="pulse-soft size-1.5 rounded-full bg-run" aria-label="a run is in progress" /> : null}
            </Link>
          );
        })}
        <Link href="/settings" className={cx(item(pathname.startsWith("/settings")), "lg:hidden")} aria-current={pathname.startsWith("/settings") ? "page" : undefined}>
          <Settings size={16} strokeWidth={1.5} aria-hidden />
          Settings
        </Link>
      </div>

      <div className="hidden flex-1 lg:block" />

      <div className="hidden px-3 pb-4 lg:block">
        <div className="mb-2 border-t border-line-soft px-2.5 pt-3">
          <div className="label mb-2.5">Integrations</div>
          <ul className="flex flex-col gap-2 text-xs text-ink-2">
            {integrations.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-2" title={i.detail}>
                <span className="truncate">{i.label}</span>
                <span className="flex items-center gap-1.5 font-mono text-[11px] text-ink-3">
                  <span className={cx("size-1.5 rounded-full", STATE_DOT[i.state])} aria-hidden />
                  {STATE_TEXT[i.state]}
                </span>
              </li>
            ))}
          </ul>
        </div>
        <Link href="/settings" className={item(pathname.startsWith("/settings"))} aria-current={pathname.startsWith("/settings") ? "page" : undefined}>
          <Settings size={16} strokeWidth={1.5} aria-hidden />
          Settings
        </Link>
      </div>
    </nav>
  );
}
