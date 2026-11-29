/**
 * A single recorded SSH command + result, persisted on the Node so the
 * admin can see exactly what the control plane ran on a host (probe + onboard
 * steps) instead of guessing from status fields.
 */
export type CommandLogEntry = {
  at: string;
  stage: 'probe' | 'onboard' | 'falco' | 'incus';
  cmd: string;
  out: string;
  code: number;
};

export function pushCommandLog(current: unknown, ...entries: CommandLogEntry[]): CommandLogEntry[] {
  const arr = Array.isArray(current) ? (current as CommandLogEntry[]) : [];
  return [...arr, ...entries];
}
