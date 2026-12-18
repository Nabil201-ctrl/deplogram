export function ResourceGauge({ label, pct }: { label: string; pct: number }) {
  const safe = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-[12px] text-text-muted">
        <span className="font-medium tracking-tight">{label}</span>
        <span className="font-mono text-[11px]">{safe}%</span>
      </div>
      <div
        role="progressbar"
        aria-valuenow={safe}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label}
        className="h-1.5 overflow-hidden rounded-sm bg-ring-track"
      >
        <div
          className="h-full w-full flex-1 origin-left overflow-hidden rounded-sm bg-accent transition-transform duration-150 ease-out"
          style={{ transform: `scaleX(${safe / 100})` }}
        />
      </div>
    </div>
  );
}
