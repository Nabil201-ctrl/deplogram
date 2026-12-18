"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ArrowsClockwise,
  ChartBar,
  CheckCircle,
  Cloud,
  Coins,
  Cpu,
  HardDrives,
  Hourglass,
  Users,
} from "@phosphor-icons/react";
import { formatNaira } from "@nairacloud/ui";
import { LivePulse, Meter, PageHead, Pill, StatCard, StatSkeleton, btnGhost } from "@/components/ui";
import { api } from "@/lib/api";

type Node = {
  id: string;
  name: string;
  status: string;
  totalCpu: number;
  totalRamMb: number;
  allocatedCpu: number;
  allocatedRamMb: number;
  allocatedStorageGb?: number;
  totalStorageGb?: number;
  lastHeartbeatMeta?: { cpuPct?: number; ramUsedMb?: number; instanceCount?: number } | null;
  instanceCount?: number;
  _count?: { instances?: number };
};

/** Business KPIs from the control-plane snapshot (`GET /v1/admin/overview`). */
type Overview = {
  users: number;
  instances: number;
  running: number;
  pendingOrders: number;
  revenue24hNgn: number;
  payments24h: number;
};

function capacityPct(nodes: Node[]): number | null {
  const total = nodes.reduce((a, n) => a + (n.totalRamMb ?? 0), 0);
  const allocated = nodes.reduce((a, n) => a + (n.allocatedRamMb ?? 0), 0);
  if (total <= 0) return null;
  return Math.round((allocated / total) * 100);
}

function nodeRamPct(n: Node): number | null {
  if (!n.totalRamMb || n.totalRamMb <= 0) return null;
  if (n.lastHeartbeatMeta?.ramUsedMb != null) {
    return Math.round((n.lastHeartbeatMeta.ramUsedMb / n.totalRamMb) * 100);
  }
  return Math.round(((n.allocatedRamMb ?? 0) / n.totalRamMb) * 100);
}

function nodeCpuPct(n: Node): number | null {
  if (n.lastHeartbeatMeta?.cpuPct != null) return Math.round(n.lastHeartbeatMeta.cpuPct);
  if (!n.totalCpu || n.totalCpu <= 0) return null;
  return Math.round(((n.allocatedCpu ?? 0) / n.totalCpu) * 100);
}

export default function UsagePage() {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [sampleCount, setSampleCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  const loadData = async () => {
    try {
      const [nodeData, usage, ov] = await Promise.all([
        api().get("/v1/admin/nodes") as Promise<Node[]>,
        api().get("/v1/admin/usage/aggregate") as Promise<{ samples: unknown }>,
        api().get("/v1/admin/overview") as Promise<Overview>,
      ]);
      setNodes(nodeData ?? []);
      setOverview(ov ?? null);
      if (typeof usage?.samples === "number") {
        setSampleCount(usage.samples);
      } else if (Array.isArray(usage?.samples)) {
        setSampleCount(usage.samples.length);
      }
    } catch (err) {
      console.error("Failed to load usage metrics", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const capPct = capacityPct(nodes);
  const memoryVals = nodes.map(nodeRamPct).filter((v): v is number => v != null);
  const memory = memoryVals.length ? memoryVals.reduce((a, v) => a + v, 0) / memoryVals.length : null;
  const pendingOrders = overview?.pendingOrders ?? 0;

  return (
    <div className="space-y-8">
      <PageHead
        title="Fleet Usage & Saturation"
        sub="Business KPIs, cluster-wide physical memory allocation and hardware capacity trends across all nodes."
        actions={
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void loadData();
            }}
            className={btnGhost}
          >
            <ArrowsClockwise size={14} className={loading ? "animate-spin" : ""} />
            <span className="hidden sm:inline">Refresh Metrics</span>
          </button>
        }
      />

      {/* Business KPIs (moved from the Dashboard) */}
      {loading ? (
        <StatSkeleton count={4} />
      ) : (
        <section aria-label="Business metrics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Total Customers"
            value={(overview?.users ?? 0).toLocaleString()}
            hint={
              <span className="text-accent flex items-center gap-1">
                <CheckCircle size={13} weight="fill" />
                <span>ACTIVE USER DIRECTORY</span>
              </span>
            }
            tone="accent"
            icon={<Users size={22} />}
          />

          <StatCard
            label="Active Instances"
            value={`${overview?.running ?? 0}`}
            hint={
              <span className="text-info flex items-center gap-1 font-mono">
                <Cloud size={13} weight="fill" />
                <span>OUT OF {overview?.instances ?? 0} PROVISIONED</span>
              </span>
            }
            tone="info"
            icon={<Cloud size={22} />}
          />

          <StatCard
            label="24h Gross Revenue"
            value={formatNaira(overview?.revenue24hNgn ?? 0)}
            hint={
              <span className="text-accent flex items-center gap-1 font-mono">
                <Coins size={13} weight="fill" />
                <span>{overview?.payments24h ?? 0} TRANSACTIONS TODAY</span>
              </span>
            }
            tone="accent"
            icon={<Coins size={22} />}
          />

          <StatCard
            label="Pending Orders"
            value={`${pendingOrders}`}
            hint={
              pendingOrders > 0 ? (
                <Link href="/orders" className="flex items-center gap-1 hover:underline">
                  <Hourglass size={13} weight="fill" />
                  <span>WAITING FOR CAPACITY</span>
                </Link>
              ) : (
                <span className="flex items-center gap-1">
                  <CheckCircle size={13} weight="fill" />
                  <span>QUEUE EMPTY</span>
                </span>
              )
            }
            tone={pendingOrders > 0 ? "warn" : "accent"}
            icon={<Hourglass size={22} />}
          />
        </section>
      )}

      {/* Fleet KPIs */}
      {loading ? (
        <StatSkeleton count={3} />
      ) : (
        <section aria-label="Fleet metrics" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard
            label="Fleet RAM Capacity"
            value={capPct == null ? "—" : `${capPct}%`}
            hint={
              <span
                className={
                  capPct != null && capPct >= 85
                    ? "text-danger flex items-center gap-1"
                    : capPct != null && capPct >= 75
                    ? "text-warning flex items-center gap-1"
                    : "text-accent flex items-center gap-1"
                }
              >
                <Cpu size={13} weight="fill" />
                <span>
                  {capPct == null
                    ? "Telemetry Pending"
                    : capPct >= 85
                    ? "Critical Threshold"
                    : capPct >= 75
                    ? "Approaching Limit"
                    : "Optimal Headroom"}
                </span>
              </span>
            }
            tone={capPct != null && capPct >= 85 ? "danger" : capPct != null && capPct >= 75 ? "warn" : "accent"}
            icon={<Cpu size={22} />}
          />
          <StatCard
            label="Physical Hosts"
            value={`${nodes.length}`}
            hint={<span>ACTIVE REGISTRATION</span>}
            tone="info"
            icon={<HardDrives size={20} />}
          />
          <StatCard
            label="Telemetry Samples"
            value={sampleCount.toLocaleString()}
            hint={<span>RECORDED DATA POINTS</span>}
            tone="accent"
            icon={<ChartBar size={20} />}
          />
        </section>
      )}

      {/* Cluster Capacity Bar */}
      <section
        aria-label="Capacity"
        className="rounded-xl border border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)] p-6 shadow-sm"
      >
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border/50 pb-4 mb-4">
          <div>
            <h2 className="text-base font-bold text-text">Fleet Capacity Allocation vs Total</h2>
            <p className="text-xs text-text-muted mt-0.5">Physical host RAM committed to customer workloads</p>
          </div>
          <p className="font-mono text-sm font-bold text-accent tabular-nums">
            {capPct == null ? "—" : `${capPct}% committed`}
          </p>
        </div>

        {capPct == null ? (
          <p className="text-sm text-text-muted py-4">Capacity telemetry not yet reported.</p>
        ) : (
          <div className="space-y-4">
            <div aria-hidden className="flex h-3 w-full overflow-hidden rounded-full bg-border/60 shadow-inner">
              <div
                className={`h-full transition-all duration-500 ${
                  capPct >= 85 ? "bg-danger" : capPct >= 75 ? "bg-warning" : "bg-accent"
                }`}
                style={{ width: `${capPct}%` }}
                title="Allocated RAM"
              />
            </div>

            <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs font-mono text-text-muted">
              <span className="flex items-center gap-2">
                <span
                  aria-hidden
                  className={`h-2 w-2 rounded-full ${
                    capPct >= 85 ? "bg-danger" : capPct >= 75 ? "bg-warning" : "bg-accent"
                  }`}
                />
                <span>Allocated ({capPct}%)</span>
              </span>
              <span className="flex items-center gap-2">
                <span aria-hidden className="h-2 w-2 rounded-full bg-text-muted/40" />
                <span>Available Headroom ({Math.max(0, 100 - capPct)}%)</span>
              </span>
            </div>

            <p className="text-xs text-text-muted leading-relaxed">
              Combined RAM pressure is <span className="font-mono font-bold text-text">{memory == null ? "—" : `${Math.round(memory)}%`}</span>.{" "}
              {memory == null
                ? ""
                : memory >= 75
                ? "Review memory headroom on hot nodes to avoid overcommit paging."
                : "Comfortable headroom for the current tenant mix."}
            </p>
          </div>
        )}
      </section>

      {/* Per Node Hardware Status (merges the Dashboard's hardware hosts panel) */}
      <section aria-label="Per-node metrics" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-text">Per-Node Saturation</h2>
          <span className="font-mono text-xs text-text-muted">{nodes.length} registered</span>
        </div>

        {nodes.length === 0 ? (
          <p className="py-6 text-center text-xs text-text-muted">No physical hosts discovered.</p>
        ) : (
          <div className="grid gap-6 md:grid-cols-2">
            {nodes.map((n) => {
              const ram = nodeRamPct(n);
              const cpu = nodeCpuPct(n);
              const count = n.lastHeartbeatMeta?.instanceCount ?? n.instanceCount ?? n._count?.instances ?? 0;
              const isOnline = n.status.toUpperCase() === "ONLINE";

              return (
                <Link
                  key={n.id}
                  href={`/nodes/${n.id}`}
                  className="block space-y-4 rounded-xl border border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)] p-6 shadow-sm transition-all hover:border-border-hover hover:shadow-[0_4px_24px_rgba(0,0,0,0.4)]"
                >
                  <div className="flex items-center justify-between gap-3 border-b border-border/50 pb-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <LivePulse status={n.status} />
                      <span className="truncate font-mono text-sm font-bold text-text">{n.name}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono text-xs text-text-muted">{count} instances</span>
                      <Pill tone={isOnline ? "accent" : "warn"} dot>
                        {n.status}
                      </Pill>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <Meter
                      label="CPU ALLOCATION"
                      pct={cpu ?? 0}
                      totalText={`${n.allocatedCpu ?? 0} / ${n.totalCpu ?? "—"} vCPU`}
                    />
                    <Meter
                      label="RAM ALLOCATION"
                      pct={ram ?? 0}
                      totalText={`${n.allocatedRamMb ?? 0} / ${n.totalRamMb ?? "—"} MB`}
                    />
                  </div>
                </Link>
              );
            })}
          </div>
        )}

        <div className="border-t border-border/50 pt-3 text-center">
          <Link
            href="/nodes"
            className="text-xs font-semibold text-accent hover:text-accent-hover transition-colors"
          >
            Open Nodes Control Hub &rarr;
          </Link>
        </div>
      </section>
    </div>
  );
}
