export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-5">
      <div className="h-7 w-48 rounded bg-surface" />
      <div className="h-40 rounded-lg border border-line bg-surface" />
      <div className="h-28 rounded-lg border border-line bg-surface" />
    </div>
  );
}
