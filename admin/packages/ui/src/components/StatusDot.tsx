import { cn } from "../lib/utils";

export type InstanceStatus =
  | "Running"
  | "Stopped"
  | "Error"
  | "Suspended"
  | "Creating"
  | "Paused"
  | "Degraded";

const DOT: Record<InstanceStatus, string> = {
  Running: "bg-accent",
  Stopped: "bg-text-muted",
  Error: "bg-danger",
  Suspended: "bg-warning",
  Creating: "bg-info",
  Paused: "bg-warning",
  Degraded: "bg-warning",
};

function normalizeStatus(status: string): InstanceStatus {
  const key = status.trim().toUpperCase().replace(/[\s-]+/g, "_");
  switch (key) {
    case "RUNNING":
    case "ACTIVE":
    case "RUNNING_UI":
      return "Running";
    case "STOPPED":
    case "STOPPING":
      return "Stopped";
    case "ERROR":
    case "FAILED":
    case "OFFLINE":
    case "DOWN":
      return "Error";
    case "DEGRADED":
    case "MAINTENANCE":
      return "Degraded";
    case "SUSPENDED":
      return "Suspended";
    case "PAUSED":
      return "Paused";
    case "CREATING":
    case "PROVISIONING":
    case "PENDING":
    case "BOOTING":
    case "REBUILDING":
    case "RESTARTING":
    case "WAITLISTED":
    case "DELETING":
      return "Creating";
    default: {
      const titled = status.charAt(0).toUpperCase() + status.slice(1).toLowerCase();
      if (titled in DOT) return titled as InstanceStatus;
      return "Stopped";
    }
  }
}

export function StatusDot({
  status,
  className,
  label = true,
}: {
  status: InstanceStatus | string;
  className?: string;
  /** When false, render only the colored dot (for tight icon slots). */
  label?: boolean;
}) {
  const normalized = normalizeStatus(status);
  return (
    <span
      className={cn("inline-flex max-w-full min-w-0 items-center gap-2", className)}
      title={normalized}
      aria-label={normalized}
    >
      <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT[normalized])} />
      {label ? (
        <span className="truncate text-xs font-medium text-text-muted">{normalized}</span>
      ) : null}
    </span>
  );
}
