export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="0.5" y="0.5" width="23" height="23" rx="6" stroke="#2E3440" />
      <path d="M15.5 6.5a6 6 0 1 0 2 9.5 4.6 4.6 0 0 1-2-9.5z" fill="#E6E8EB" />
      <rect x="15" y="5" width="2" height="2" fill="#7B8CFF" />
    </svg>
  );
}
