export function CapacityBanner({ plan }: { plan: string }) {
  return (
    <div role="alert" className="rounded-sm border border-warning bg-surface px-4 py-3 text-sm text-text">
      {plan} — currently unavailable. <a href="/signup">Sign up</a> to be notified when capacity opens.
    </div>
  );
}
