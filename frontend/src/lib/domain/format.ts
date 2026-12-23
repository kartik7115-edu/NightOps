const TZ = "Asia/Kolkata";

function parts(iso: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(new Date(iso)).reduce<Record<string, string>>((acc, p) => {
    acc[p.type] = p.value;
    return acc;
  }, {});
}

/** 03:12 */
export function hm(iso: string): string {
  const p = parts(iso);
  return `${p.hour}:${p.minute}`;
}
/** 03:12:07 */
export function hms(iso: string): string {
  const p = parts(iso);
  return `${p.hour}:${p.minute}:${p.second}`;
}
/** Tue 22 Dec */
export function dayShort(iso: string): string {
  const p = parts(iso);
  return `${p.weekday} ${p.day} ${p.month}`;
}
/** Tuesday, 22 December 2026 */
export function dayLong(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric",
  }).format(new Date(iso));
}
/** 2h 08m */
export function duration(fromIso: string, toIso: string): string {
  const mins = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}
/** 41h 06m from minutes */
export function debt(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}
/** "4s ago" relative to a reference time (never the wall clock for mock data). */
export function ago(iso: string, refIso: string): string {
  const s = Math.max(0, Math.round((Date.parse(refIso) - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}
export function num(n: number): string {
  return new Intl.NumberFormat("en-IN").format(n);
}
const WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
export function word(n: number): string {
  return WORDS[n] ?? String(n);
}
export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}
