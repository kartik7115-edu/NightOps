import Link from "next/link";
import { cx } from "./cx";

type Variant = "primary" | "secondary" | "ghost" | "danger";
const base = "inline-flex h-8 items-center justify-center gap-2 rounded-md px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors";
const variants: Record<Variant, string> = {
  primary: "bg-ink text-canvas hover:bg-white",
  secondary: "border border-line-strong bg-raised text-ink hover:border-ink-4",
  ghost: "text-ink-2 hover:bg-hover hover:text-ink",
  danger: "border border-[#4a2427] bg-raised text-[#ff9a9d] hover:border-fail",
};

export function Button({ variant = "secondary", className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button className={cx(base, variants[variant], className)} {...rest} />;
}

export function ButtonLink({ variant = "secondary", className, href, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { variant?: Variant; href: string }) {
  if (href.startsWith("http")) {
    return <a href={href} target="_blank" rel="noreferrer" className={cx(base, variants[variant], className)} {...rest} />;
  }
  return <Link href={href} className={cx(base, variants[variant], className)} {...rest} />;
}
