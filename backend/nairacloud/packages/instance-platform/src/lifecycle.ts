/**
 * Instance lifecycle state machine.
 *
 * Every transition is a tracked, retryable job with rollback on failure.
 * See docs/LIFECYCLE.md for the full diagram and transition table.
 */

export type InstanceStatus =
  | 'CREATING'
  | 'PROVISIONING'
  | 'RUNNING'
  | 'STOPPED'
  | 'STARTING'
  | 'REBUILDING'
  | 'WAITLISTED'
  | 'ERROR'
  | 'DELETING'
  | 'DELETED';

/**
 * Valid transitions for the instance state machine.
 *
 * ```text
 * Creating ──┬─► Provisioning ──► Running ──┬─► Stopped ─► Starting ─► Running
 *           │                              │            ▲
 *           │                              ▼            │
 *           │                         Rebuilding ────────┤
 *           │                              │
 *           └─► Error (failed)            │
 *            ▲                           │
 *            │                           ▼
 *         Waitlisted ◄──── NO_CAPACITY ────────────────────
 *                                        │
 *                                        ▼
 *                                  Deleting ─► Deleted
 * ```
 */
export const TRANSITIONS: Record<InstanceStatus, InstanceStatus[]> = {
  CREATING: ['PROVISIONING', 'WAITLISTED', 'ERROR'],
  PROVISIONING: ['RUNNING', 'ERROR', 'WAITLISTED'],
  RUNNING: ['STOPPED', 'REBUILDING', 'DELETING'],
  STOPPED: ['STARTING', 'DELETING'],
  STARTING: ['RUNNING', 'ERROR'],
  REBUILDING: ['RUNNING', 'ERROR'],
  WAITLISTED: ['PROVISIONING', 'ERROR', 'DELETING'],
  ERROR: ['PROVISIONING', 'DELETING'],
  DELETING: ['DELETED'],
  DELETED: [],
};

/** Return true if `from → to` is a permitted state transition. */
export function canTransition(from: InstanceStatus, to: InstanceStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}
