import type { StatusMotion, StatusTone } from "@/components/shared/status-dot"

export type Filter = "all" | "running" | "provisioning" | "stopped" | "issues"

function normalizeStatus(status?: string | null): string {
  return (status ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_")
}

export function statusMeta(status?: string | null): {
  bucket: Exclude<Filter, "all">
  label: string
  tone: StatusTone
  motion: StatusMotion
} {
  const key = normalizeStatus(status)
  if (key === "RUNNING" || key === "ACTIVE") {
    return { bucket: "running", label: "Running", tone: "success", motion: "live" }
  }
  if (["CREATING", "BOOTING", "REBUILDING", "RESTARTING", "WAITLISTED", "PROVISIONING", "DELETING", "PENDING", "STOPPING"].includes(key)) {
    return {
      bucket: "provisioning",
      label: key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
      tone: "progress",
      motion: "progress",
    }
  }
  if (key === "STOPPED") {
    return { bucket: "stopped", label: "Stopped", tone: "muted", motion: "still" }
  }
  if (["ERROR", "FAILED", "OFFLINE", "DOWN", "DEGRADED", "MAINTENANCE", "SUSPENDED", "PAUSED"].includes(key)) {
    return {
      bucket: "issues",
      label: key.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
      tone: ["ERROR", "FAILED", "OFFLINE", "DOWN"].includes(key) ? "danger" : "muted",
      motion: ["ERROR", "FAILED", "OFFLINE", "DOWN"].includes(key) ? "alert" : "still",
    }
  }
  return {
    bucket: "issues",
    label: status?.trim() || "Unknown",
    tone: "muted",
    motion: "still",
  }
}

export function formatRam(mb?: number): string {
  if (!mb) return "—"
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB` : `${mb} MB`
}
