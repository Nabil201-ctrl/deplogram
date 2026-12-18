"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  WarningOctagon,
  ArrowRight,
  ArrowClockwise,
  Plus,
  ShieldCheck,
} from "@phosphor-icons/react";
import { PageHead, Pill, LivePulse, btnPrimary, btnGhost } from "@/components/ui";
import { api } from "@/lib/api";

type OverviewNode = {
  id: string;
  name: string;
  status: string;
  allocatedRamMb?: number;
  totalRamMb?: number;
  usedRamMb?: number;
  ip?: string;
  region?: string;
};

type Incident = {
  id: string;
  title: string;
  status: string;
  component: string;
  severity?: "low" | "medium" | "high";
  message?: string;
  summary?: string;
  createdAt?: string;
  startedAt?: string;
  updatedAt?: string;
};

type SecurityEvent = {
  id: string;
  kind?: string;
  rule?: string;
  reason?: string;
  priority?: string;
  instanceHostname?: string;
  instanceId?: string;
  nodeName?: string;
  occurredAt?: string;
  createdAt?: string;
};

function nodeRamPct(n: OverviewNode): number | null {
  if (!n.totalRamMb || n.totalRamMb <= 0) return null;
  const used = n.usedRamMb ?? n.allocatedRamMb ?? 0;
  return Math.round((used / n.totalRamMb) * 100);
}

export default function OverviewPage() {
  const [nodes, setNodes] = useState<OverviewNode[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([]);
  const [loading, setLoading] = useState(true);

  const loadData = async () => {
    try {
      const [overview, inc, sec] = await Promise.all([
        // Node inventory feeds the alert stream below. Business and fleet
        // metrics live on the Usage Metrics page (/usage).
        api().get("/v1/admin/overview") as Promise<{ nodes: OverviewNode[] }>,
        api().get("/v1/admin/incidents") as Promise<Incident[]>,
        api().get("/v1/admin/security-events?status=OPEN&limit=5") as Promise<{
          items?: SecurityEvent[];
        }>,
      ]);

      setNodes(overview.nodes ?? []);
      setIncidents(inc ?? []);
      setSecurityEvents(sec?.items ?? []);
    } catch (err) {
      console.error("Failed to load overview alerts", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  // Active alerts from offline/degraded nodes and non-resolved incidents
  const alerts: { tone: "danger" | "warn"; title: string; at: string; href: string; body: string }[] = [
    ...securityEvents.map((e) => ({
      tone: "danger" as "danger" | "warn",
      title: `${
        (e.kind ?? "") === "quarantine" ? "Quarantined container" : "Egress breach"
      }: ${e.instanceHostname || e.instanceId || "unknown"} on ${e.nodeName ?? "node"}`,
      at: e.occurredAt ?? e.createdAt ?? "",
      href: "/quarantine",
      body: e.rule || e.reason || "Security event detected by a node watchdog.",
    })),
    ...nodes
      .filter((n) => n.status !== "ONLINE")
      .map((n) => {
        const ram = nodeRamPct(n);
        return {
          tone: (n.status === "OFFLINE" ? "danger" : "warn") as "danger" | "warn",
          title: `Node ${n.name} is ${n.status.toLowerCase()}`,
          at: "",
          href: `/nodes/${n.id}`,
          body:
            ram == null
              ? `Host reported status ${n.status}. No capacity telemetry available.`
              : `RAM allocated at ${ram}% (${n.allocatedRamMb ?? 0} / ${n.totalRamMb} MB).`,
        };
      }),
    ...incidents
      .filter((i) => i.status.toLowerCase() !== "resolved")
      .map((i) => ({
        tone: (i.severity === "high" ? "danger" : "warn") as "danger" | "warn",
        title: `[${i.component.toUpperCase()}] ${i.title}`,
        at: i.updatedAt ?? i.startedAt ?? "",
        href: "/incidents",
        body: i.summary ?? i.message ?? "Active operational incident under investigation.",
      })),
  ];

  return (
    <div className="space-y-8">
      {/* Top Banner / Heading */}
      <PageHead
        title="Command Center"
        sub="Global control plane for NairaCloud infrastructure. 100% data sovereignty."
        badge={
          <div className="hidden sm:flex items-center gap-2 rounded-full border border-accent/30 bg-accent/10 px-3 py-1 font-mono text-[10px] font-bold text-accent">
            <LivePulse status="ONLINE" />
            <span>ALL SYSTEMS ONLINE</span>
          </div>
        }
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void loadData();
              }}
              title="Refresh telemetry"
              className={btnGhost}
            >
              <ArrowClockwise size={14} className={loading ? "animate-spin" : ""} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <Link href="/instances" className={btnGhost}>
              Fleet View
            </Link>
            <Link href="/nodes" className={btnPrimary}>
              <Plus size={14} weight="bold" />
              <span>Manage Nodes</span>
            </Link>
          </div>
        }
      />

      <section
        aria-label="Live alerts"
        className="rounded-xl border border-border/80 bg-surface/30 shadow-sm overflow-hidden backdrop-blur-sm"
      >
        <div className="flex items-center justify-between border-b border-border/60 p-5 bg-surface/50">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-warning/10 text-warning">
              <WarningOctagon size={16} weight="bold" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-text">System Alerts & Incidents</h2>
              <p className="text-[11px] text-text-muted">Live alarms from compute nodes, webhooks, and provisioning</p>
            </div>
          </div>
          <Link
            href="/incidents"
            className="flex items-center gap-1 text-xs font-semibold text-accent hover:text-accent-hover transition-colors"
          >
            <span>View all incidents</span>
            <ArrowRight size={12} weight="bold" />
          </Link>
        </div>

        <div className="p-5 space-y-3">
          {alerts.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/70 p-8 text-center bg-surface/20">
              <ShieldCheck size={28} className="mx-auto text-accent mb-2" />
              <p className="text-sm font-medium text-text">All systems operating within normal parameters.</p>
              <p className="text-xs text-text-muted mt-1">Zero active anomalies or hardware disruptions detected.</p>
            </div>
          ) : (
            alerts.map((a, i) => (
              <Link
                key={i}
                href={a.href}
                className="flex items-start gap-4 rounded-lg border border-border/70 bg-surface/50 p-4 transition-all hover:border-border-hover hover:bg-surface"
              >
                <div className="mt-0.5 shrink-0">
                  <Pill tone={a.tone} dot>
                    {a.tone === "danger" ? "CRITICAL" : "NOTICE"}
                  </Pill>
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold text-text truncate">{a.title}</h3>
                  <p className="mt-1 text-xs text-text-muted leading-relaxed">{a.body}</p>
                  {a.at && (
                    <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-text-muted/60">
                      {new Date(a.at).toLocaleString("en-NG")}
                    </p>
                  )}
                </div>
                <ArrowRight size={14} className="shrink-0 text-text-muted self-center" />
              </Link>
            ))
          )}
        </div>
      </section>

      {/* Quick Operations Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Link
          href="/nodes"
          className="flex items-center justify-between rounded-lg border border-border/70 bg-surface/40 p-4 hover:border-accent/40 hover:bg-surface transition-all group"
        >
          <div>
            <p className="font-semibold text-xs text-text">Inspect Nodes</p>
            <p className="text-[11px] text-text-muted mt-0.5">Slicing & SSH probes</p>
          </div>
          <ArrowRight size={14} className="text-text-muted group-hover:text-accent group-hover:translate-x-0.5 transition-all" />
        </Link>

        <Link
          href="/transactions"
          className="flex items-center justify-between rounded-lg border border-border/70 bg-surface/40 p-4 hover:border-accent/40 hover:bg-surface transition-all group"
        >
          <div>
            <p className="font-semibold text-xs text-text">Wallet Ledger</p>
            <p className="text-[11px] text-text-muted mt-0.5">Deductions & balances</p>
          </div>
          <ArrowRight size={14} className="text-text-muted group-hover:text-accent group-hover:translate-x-0.5 transition-all" />
        </Link>

        <Link
          href="/abuse"
          className="flex items-center justify-between rounded-lg border border-border/70 bg-surface/40 p-4 hover:border-accent/40 hover:bg-surface transition-all group"
        >
          <div>
            <p className="font-semibold text-xs text-text">SecOps & Abuse</p>
            <p className="text-[11px] text-text-muted mt-0.5">Automated detection queue</p>
          </div>
          <ArrowRight size={14} className="text-text-muted group-hover:text-accent group-hover:translate-x-0.5 transition-all" />
        </Link>

        <Link
          href="/quarantine"
          className="flex items-center justify-between rounded-lg border border-danger/40 bg-danger/5 p-4 hover:border-danger/60 hover:bg-danger/10 transition-all group"
        >
          <div>
            <p className="font-semibold text-xs text-text">Security Quarantine</p>
            <p className="text-[11px] text-text-muted mt-0.5">
              {securityEvents.length > 0
                ? `${securityEvents.length} active event${securityEvents.length === 1 ? "" : "s"}`
                : "Breakout containment"}
            </p>
          </div>
          <ArrowRight size={14} className="text-danger/70 group-hover:text-danger group-hover:translate-x-0.5 transition-all" />
        </Link>
      </div>
    </div>
  );
}
