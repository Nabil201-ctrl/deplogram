"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  ShieldWarning,
  Prohibit,
  CheckCircle,
  ArrowsClockwise,
  Cloud,
  HardDrives,
  ShieldCheck,
} from "@phosphor-icons/react";
import { PageHead, Pill, TableSkeleton, EmptyState, btnGhost } from "@/components/ui";
import { api } from "@/lib/api";

type SecurityEvent = {
  id: string;
  nodeId?: string;
  nodeName?: string;
  instanceId?: string;
  instanceHostname?: string;
  userId?: string;
  kind?: string;
  status: string;
  rule?: string;
  priority?: string;
  reason?: string;
  output?: string;
  containerIp?: string;
  dstIp?: string;
  dstPort?: string;
  occurredAt?: string;
  createdAt?: string;
  dryRun?: boolean;
  enforcedAt?: string | null;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
};

type Filter = "open" | "quarantine" | "egress_breach" | "all";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "quarantine", label: "Quarantined" },
  { key: "egress_breach", label: "Egress Breaches" },
  { key: "all", label: "All History" },
];

export default function QuarantinePage() {
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [summary, setSummary] = useState<{ open: number; quarantined: number; dryRun: number }>({
    open: 0,
    quarantined: 0,
    dryRun: 0,
  });
  const [filter, setFilter] = useState<Filter>("open");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (f: Filter) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: "100" });
      if (f === "open") params.set("status", "OPEN");
      else if (f === "quarantine") params.set("kind", "quarantine");
      else if (f === "egress_breach") params.set("kind", "egress_breach");
      const data = (await api().get(`/v1/admin/security-events?${params.toString()}`)) as {
        items: SecurityEvent[];
        summary?: { open: number; quarantined: number; dryRun: number };
      };
      setEvents(data.items ?? []);
      if (data.summary) setSummary(data.summary);
    } catch {
      toast.error("Failed to load security events");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(filter);
  }, [filter, load]);

  const resolve = async (id: string) => {
    try {
      await api().post(`/v1/admin/security-events/${id}/resolve`, {});
      toast.success("Security event resolved");
      await load(filter);
    } catch {
      toast.error("Failed to resolve event");
    }
  };

  return (
    <div className="space-y-6">
      <PageHead
        title="Security Quarantine"
        sub="Zero-trust forensics: falco-detected container breakouts auto-quarantined by node watchdogs, plus blocked egress attempts."
        actions={
          <button
            type="button"
            onClick={() => void load(filter)}
            className={btnGhost}
          >
            <ArrowsClockwise size={14} className={loading ? "animate-spin" : ""} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        }
      />

      {/* Summary counters */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-danger/40 bg-danger/10 p-4">
          <div className="flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-wider text-danger">
            <Prohibit size={13} weight="bold" />
            <span>Open Quarantines</span>
          </div>
          <p className="mt-1 font-mono text-2xl font-bold text-text">{summary.quarantined}</p>
        </div>
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-4">
          <div className="flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-wider text-warning">
            <ShieldWarning size={13} weight="bold" />
            <span>Open Events</span>
          </div>
          <p className="mt-1 font-mono text-2xl font-bold text-text">{summary.open}</p>
        </div>
        <div className="rounded-lg border border-info/40 bg-info/10 p-4">
          <div className="flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-wider text-info">
            <ShieldCheck size={13} weight="bold" />
            <span>QUARANTINE · DRY-RUN</span>
          </div>
          <p className="mt-1 font-mono text-2xl font-bold text-info">{summary.dryRun}</p>
          <p className="mt-1 text-xs text-info/80">
            detected but NOT enforced — instance was not suspended and the owner was not notified
          </p>
        </div>
      </section>

      {/* Filter tabs */}
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={`press rounded-md border px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wider transition-colors ${
              filter === f.key
                ? "border-accent/50 bg-accent/10 text-accent"
                : "border-border/70 bg-surface/40 text-text-muted hover:border-border-hover hover:text-text"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {loading ? (
        <TableSkeleton rows={3} cols={4} />
      ) : events.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck size={36} className="text-accent" />}
          title={filter === "open" ? "No active security events" : "Nothing recorded here"}
          description="Zero containers quarantined and no blocked egress on the fleet. Node watchdogs are armed."
        />
      ) : (
        <div className="space-y-4">
          {events.map((e) => {
            const isOpen = (e.status ?? "").toUpperCase() === "OPEN";
            const isQuarantine = (e.kind ?? "") === "quarantine";
            const isDryRun = Boolean(e.dryRun);
            const label = e.instanceHostname || e.instanceId || "unknown";
            const title = e.rule || e.reason || "Security event";
            const dateStr = e.occurredAt ?? e.createdAt;
            const evidence =
              e.output ||
              [
                e.containerIp ? `containerIp=${e.containerIp}` : null,
                e.dstIp ? `dst=${e.dstIp}${e.dstPort ? `:${e.dstPort}` : ""}` : null,
                e.priority ? `priority=${e.priority}` : null,
              ]
                .filter(Boolean)
                .join("\n") ||
              "No telemetry payload attached.";

            return (
              <article
                key={e.id}
                className={`rounded-xl border p-6 shadow-sm transition-all hover:border-border-hover ${
                  isQuarantine && isOpen
                    ? "border-danger/50 bg-[linear-gradient(145deg,rgba(255,92,92,0.06)_0%,var(--bg)_100%)]"
                    : "border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)]"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/50 pb-4 mb-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <span
                        className={`font-mono text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${
                          isQuarantine
                            ? isDryRun
                              ? "text-warning bg-warning/10 border-warning/30"
                              : "text-danger bg-danger/10 border-danger/30"
                            : "text-warning bg-warning/10 border-warning/30"
                        }`}
                      >
                        {isQuarantine
                          ? isDryRun
                            ? "QUARANTINE · DRY-RUN"
                            : "QUARANTINED"
                          : "EGRESS BREACH"}
                      </span>
                      {isDryRun && (
                        <span
                          className="font-mono text-[10px] font-bold uppercase tracking-wider text-warning border border-warning/40 bg-warning/10 px-2 py-0.5 rounded"
                          title="Detected but NOT enforced — instance was not suspended and the owner was not notified."
                        >
                          not enforced
                        </span>
                      )}
                      {e.priority && (
                        <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted border border-border/70 px-2 py-0.5 rounded">
                          {e.priority}
                        </span>
                      )}
                      <h2 className="text-base font-bold text-text font-mono">{title}</h2>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-text-muted mt-2">
                      <div className="flex items-center gap-1">
                        <Cloud size={13} />
                        <span>VM:</span>
                        <Link
                          href={`/instances/${e.instanceId}`}
                          className="text-accent hover:underline"
                        >
                          {label}
                        </Link>
                      </div>
                      {e.nodeId && (
                        <div className="flex items-center gap-1">
                          <HardDrives size={13} />
                          <span>Node:</span>
                          <Link href={`/nodes/${e.nodeId}`} className="text-accent hover:underline">
                            {e.nodeName || e.nodeId}
                          </Link>
                        </div>
                      )}
                      {dateStr && <span>AT: {new Date(dateStr).toLocaleString("en-NG")}</span>}
                    </div>
                  </div>

                  <Pill tone={isOpen ? (isQuarantine ? "danger" : "warn") : "accent"} dot>
                    {e.status}
                  </Pill>
                </div>

                <div className="space-y-1.5 mb-4">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted">
                    Forensic Evidence:
                  </span>
                  <pre className="rounded-lg border border-border/60 bg-bg p-3.5 font-mono text-xs text-text-muted leading-relaxed overflow-x-auto whitespace-pre-wrap">
                    {evidence}
                  </pre>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border/40">
                  {isOpen ? (
                    <button
                      type="button"
                      onClick={() => void resolve(e.id)}
                      className="press rounded-md border border-border/70 bg-surface/40 px-3.5 py-1.5 font-mono text-xs font-bold uppercase tracking-wider text-text hover:border-accent/40 hover:text-accent transition-colors"
                    >
                      Acknowledge / Resolve
                    </button>
                  ) : (
                    <p className="font-mono text-[11px] text-accent font-semibold flex items-center gap-1.5">
                      <CheckCircle size={14} weight="fill" />
                      <span>
                        Resolved
                        {e.resolvedBy ? ` by ${e.resolvedBy}` : ""}
                        {e.resolvedAt ? ` · ${new Date(e.resolvedAt).toLocaleString("en-NG")}` : ""}
                      </span>
                    </p>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
