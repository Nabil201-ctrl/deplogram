/** Calendar-month billing advance (shared by create, checkout success, renewals). */
export function addMonth(from: Date): Date {
  const d = new Date(from);
  d.setMonth(d.getMonth() + 1);
  return d;
}

/** Calendar-month billing rewind (usage window for the period ending at `from`). */
export function subMonth(from: Date): Date {
  const d = new Date(from);
  d.setMonth(d.getMonth() - 1);
  return d;
}
