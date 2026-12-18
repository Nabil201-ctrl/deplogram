"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  SquaresFour,
  TerminalWindow,
  Plus,
  ArrowClockwise,
  Cpu,
  HardDrives,
  CheckCircle,
  Warning,
  XCircle,
  Clock,
  ArrowRight,
  Trash,
  Note,
  LockSimple,
  LockSimpleOpen,
  Users,
} from "@phosphor-icons/react";
import { PageHead, Pill, Meter, CopyBadge, LivePulse, TableSkeleton, EmptyState, btnPrimary, btnGhost } from "@/components/ui";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Modal } from "@/components/modal";
import { NodeTerminal, CommandLogEntry } from "@/components/node-terminal";
import { ProbeAgentConsole } from "@/components/probe-agent-console";
import { OnboardModal } from "./onboard-modal";
import { api } from "@/lib/api";
import { useRealtime, ProbeProgressData } from "@/hooks/use-realtime";

type HeartbeatMeta = {
  cpuPct?: number;
  ramUsedMb?: number;
  diskUsedGb?: number;
  instanceCount?: number;
  agentInstanceCount?: number;
  orphanInstanceCount?: number;
};

type Node = {
  id: string;
  name: string;
  status: string;
  region: string;
  provider?: string | null;
  hostname?: string | null;
  ip?: string | null;
  agentVersion?: string | null;
  agentTargetVersion?: string | null;
  totalCpu: number;
  totalRamMb: number;
  totalStorageGb: number;
  allocatedCpu: number;
  allocatedRamMb: number;
  allocatedStorageGb: number;
  lastHeartbeatAt?: string | null;
  lastHeartbeatMeta?: HeartbeatMeta | null;
  sellPlan?: { mode?: string; plan?: string; slices?: number; cpuPerSlice?: number; ramMbPerSlice?: number; storageGbPerSlice?: number } | null;
  commandLog?: CommandLogEntry[] | null;
  onboardError?: string | null;
  isPrivate?: boolean;
  purpose?: string;
  /** true = Docker/DinD pool; false = no-Docker pool */
  allowsContainerization?: boolean;
  runtime?: string;
  privateAllowUserIds?: string[];
  /** Derived server-side: private node with an empty allowlist. Unreachable
   *  by every caller — dead capacity, not reserved capacity. */
  deadCapacity?: boolean;
  allowlistSize?: number;
  _count?: { instances?: number };
};

type PurposeTone = Record<string, "accent" | "warn" | "info" | "muted" | "danger" | "purple">;

const PURPOSE_TONE: PurposeTone = {
  public: "accent",
  partner: "purple",
  private: "muted",
  dedicated: "info",
};

const PURPOSE_LABEL: Record<string, string> = {
  public: "Public",
  partner: "Partner",
  private: "Private",
  dedicated: "Dedicated",
};

type AgentRelease = {
  id: string;
  version: string;
  sha256: string;
  sizeBytes?: number;
  fileName?: string;
  notes?: string;
  active: boolean;
  createdAt?: string;
};

function pctOrNull(used: number | undefined, total: number | undefined): number {
  if (used == null || total == null || total <= 0) return 0;
  return Math.min(100, Math.round((used / total) * 100));
}

function nodeMetrics(n: Node) {
  const meta = n.lastHeartbeatMeta ?? {};
  // Prefer platform allocation so orphan host containers do not inflate bars.
  const cpuPct = pctOrNull(n.allocatedCpu, n.totalCpu);
  const ramPct = pctOrNull(n.allocatedRamMb, n.totalRamMb);
  const diskPct = pctOrNull(n.allocatedStorageGb, n.totalStorageGb);
  // Platform VMs only — never agentInstanceCount / raw Docker guests.
  const instances =
    typeof meta.instanceCount === "number"
      ? meta.instanceCount
      : (n._count?.instances ?? 0);
  const orphans = meta.orphanInstanceCount ?? 0;
  const heartbeat = n.lastHeartbeatAt
    ? new Date(n.lastHeartbeatAt).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : "—";

  return { cpuPct, ramPct, diskPct, instances, orphans, heartbeat };
}

export default function NodesPage() {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<"grid" | "terminal">("grid");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [releases, setReleases] = useState<AgentRelease[]>([]);
  const [updateNode, setUpdateNode] = useState<Node | null>(null);
  const [updateReleaseId, setUpdateReleaseId] = useState("");
  const [updatingAgent, setUpdatingAgent] = useState(false);
  const [probeFeed, setProbeFeed] = useState<ProbeProgressData[]>([]);

  // Dialog actions
  const [actionNode, setActionNode] = useState<{ node: Node; type: "drain" | "maintenance" | "reconcile" } | null>(null);
  const [unboardNode, setUnboardNode] = useState<{ node: Node; notes: string } | null>(null);
  const [privateToggleNode, setPrivateToggleNode] = useState<{ node: Node; notes: string } | null>(null);
  const [purposeNode, setPurposeNode] = useState<{ node: Node; notes: string } | null>(null);
  const [containerizationNode, setContainerizationNode] = useState<{
    node: Node;
    allowsContainerization: boolean;
    notes: string;
  } | null>(null);
  const [allowlistNode, setAllowlistNode] = useState<{ node: Node; emails: string; notes: string } | null>(null);

  const { isConnected, probeProgress, error: socketError, clearProbeProgress } = useRealtime();

  // Sync only NEW events from global probeProgress to local probeFeed
  // Avoids re-displaying old historical events on mount/page changes
  useEffect(() => {
    if (probeProgress.length === 0) return;
    setProbeFeed((prev) => {
      // Find the first event in probeProgress that's newer than our last event
      const lastEvent = prev[prev.length - 1];
      const lastLocalTime = lastEvent?.timestamp ? new Date(lastEvent.timestamp).getTime() : 0;
      const newEvents = probeProgress.filter((e) => e.timestamp && new Date(e.timestamp).getTime() > lastLocalTime);
      if (newEvents.length === 0) return prev;
      return [...prev, ...newEvents].slice(-300); // Keep max 300 events
    });
  }, [probeProgress]);

  // Proactively refresh CSRF token on mount to ensure mutating requests work
  useEffect(() => {
    api().post("/v1/auth/refresh", {}).catch(() => {
      // Silently fail - the retry mechanism in api client will handle CSRF errors
    });
  }, []);

  const loadNodes = async () => {
    try {
      const data = (await api().get("/v1/admin/nodes")) as Node[];
      setNodes(data ?? []);
      if (!selectedNodeId && data?.length) {
        setSelectedNodeId(data[0]!.id);
      }
    } catch (err) {
      toast.error("Failed to load compute nodes");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadNodes();
  }, []);

  useEffect(() => {
    if (!nodes.some((n) => n.status === "PROVISIONING")) return;
    const timer = setInterval(() => { void loadNodes(); }, 4000);
    return () => clearInterval(timer);
  }, [nodes]);

  const handleDrain = async (node: Node) => {
    try {
      await api().post(`/v1/admin/nodes/${node.id}/drain`, {});
      toast.success(`${node.name} marked as DRAINING`, {
        description: "No new instances will be scheduled on this machine.",
      });
      await loadNodes();
    } catch {
      toast.error("Failed to drain node");
    }
    setActionNode(null);
  };

  const handleMaintenance = async (node: Node) => {
    try {
      await api().post(`/v1/admin/nodes/${node.id}/maintenance`, {});
      toast.success(`${node.name} set to MAINTENANCE mode`);
      await loadNodes();
    } catch {
      toast.error("Failed to set maintenance mode");
    }
    setActionNode(null);
  };

  const handleUpdateAgent = async (node: Node, releaseId: string) => {
    setUpdatingAgent(true);
    try {
      const res = await api().post<{ from?: string | null; to?: string }>(
        `/v1/admin/nodes/${node.id}/restart-agent`,
        releaseId ? { releaseId } : {},
      );
      toast.success(`Agent update started on ${node.name}`, {
        description: `v${res.from ?? "?"} → v${res.to ?? "?"}. The binary swaps in place; running instances are never restarted.`,
      });
      setUpdateNode(null);
      await loadNodes();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start agent update");
    } finally {
      setUpdatingAgent(false);
    }
  };

  const openUpdateAgent = async (node: Node) => {
    setUpdateNode(node);
    setUpdateReleaseId("");
    try {
      const rows = await api().get<AgentRelease[]>("/v1/admin/agent-releases");
      const list = Array.isArray(rows) ? rows : [];
      setReleases(list);
      setUpdateReleaseId(list.find((r) => r.active)?.id ?? list[0]?.id ?? "");
    } catch (err) {
      setReleases([]);
      toast.error(err instanceof Error ? err.message : "Failed to load agent releases");
    }
  };

  const handleRetryOnboard = async (node: Node) => {
    try {
      // Clear the live feed so the new onboard shows fresh events
      setProbeFeed([]);
      clearProbeProgress();
      await api().post(`/v1/admin/nodes/${node.id}/retry-onboard`, {});
      toast.success(`Onboard re-queued for ${node.name}`, {
        description: "Watch the live feed and node page for the install log.",
      });
      await loadNodes();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to retry onboard");
    }
  };

  const handleReconcile = async (node: Node) => {
    try {
      await api().post(`/v1/admin/nodes/${node.id}/reconcile-containers`, {});
      toast.success(`Container reconciliation triggered for ${node.name}`);
      await loadNodes();
    } catch {
      toast.error("Failed to trigger reconciliation");
    }
    setActionNode(null);
  };

  const handleUnboard = async (node: Node, notes: string) => {
    try {
      await api().del(`/v1/admin/nodes/${node.id}`, { notes });
      toast.success(`${node.name} unboarded`, {
        description: "Node removed from cluster and backup snapshot created.",
      });
      await loadNodes();
    } catch (err: any) {
      toast.error(err?.message || "Failed to unboard node");
    }
    setUnboardNode(null);
  };

  const handlePrivateToggle = async (node: Node, notes: string) => {
    try {
      const res = await api().post<{ isPrivate: boolean }>(`/v1/admin/nodes/${node.id}/toggle-private`, { notes });
      toast.success(`${node.name} marked as ${res.isPrivate ? "private" : "public"}`, {
        description: res.isPrivate
          ? "Node excluded from customer provisioning — only allowlisted users can be scheduled onto it."
          : "Node available for automatic customer provisioning.",
      });
      await loadNodes();
    } catch (err: any) {
      toast.error(err?.message || "Failed to toggle private status");
    }
    setPrivateToggleNode(null);
  };

  const handleSetPurpose = async (node: Node, purpose: string, notes: string) => {
    try {
      const res = await api().patch<{ purpose: string; isPrivate: boolean; agentResync?: string }>(
        `/v1/admin/nodes/${node.id}/purpose`,
        { purpose, notes },
      );
      const label = PURPOSE_LABEL[purpose] ?? purpose;
      if (res.agentResync === "queued") {
        toast.success(`${node.name} purpose set to ${label}`, {
          description: "The node agent is being re-synced so dedicated/privileged limits take effect.",
        });
      } else if (res.agentResync === "failed") {
        toast.warning(`${node.name} purpose set to ${label}`, {
          description: "Saved, but the agent could not be re-synced. Use “Retry Onboard” to apply it.",
        });
      } else {
        toast.success(`${node.name} purpose set to ${label}`);
      }
      await loadNodes();
    } catch (err: any) {
      toast.error(err?.message || "Failed to set node purpose");
    }
    setPurposeNode(null);
  };

  const handleSetContainerization = async (
    node: Node,
    allowsContainerization: boolean,
    notes: string,
  ) => {
    try {
      const res = await api().patch<{
        allowsContainerization: boolean;
        agentResync?: string;
      }>(`/v1/admin/nodes/${node.id}/containerization`, { allowsContainerization, notes });
      const label = allowsContainerization ? "Docker pool" : "No-Docker pool";
      if (res.agentResync === "queued") {
        toast.success(`${node.name} set to ${label}`, {
          description: "The node agent is being re-synced so DinD limits take effect.",
        });
      } else if (res.agentResync === "failed") {
        toast.warning(`${node.name} set to ${label}`, {
          description: "Saved, but the agent could not be re-synced. Use “Retry Onboard” to apply it.",
        });
      } else {
        toast.success(`${node.name} set to ${label}`);
      }
      await loadNodes();
    } catch (err: any) {
      toast.error(err?.message || "Failed to set containerization pool");
    }
    setContainerizationNode(null);
  };

  const handleSetAllowlist = async (node: Node, emails: string, notes: string) => {
    const emailList = emails
      .split(/[,\n]+/)
      .map((e) => e.trim())
      .filter(Boolean);
    try {
      await api().post<{ emails: string[]; privateAllowUserIds: string[]; isPrivate: boolean }>(
        `/v1/admin/nodes/${node.id}/private-allowlist`,
        { emails: emailList, notes },
      );
      toast.success(`${node.name} allowlist updated (${emailList.length} user(s))`);
      await loadNodes();
    } catch (err: any) {
      toast.error(err?.message || "Failed to update allowlist");
    }
    setAllowlistNode(null);
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? nodes[0] ?? null;

  return (
    <div className="space-y-6">
      <PageHead
        title="Compute Nodes"
        sub="Bare-metal and virtualized hosts powering NairaCloud instances. Monitor live hardware, drain capacity, or onboard new machines over SSH."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-md border border-border/70 bg-surface/40 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                className={`flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold transition-all ${
                  viewMode === "grid" ? "bg-accent font-bold text-accent-fg shadow-sm" : "text-text-muted hover:text-text"
                }`}
              >
                <SquaresFour size={14} weight="bold" />
                <span>Rack View</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("terminal")}
                className={`flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold transition-all ${
                  viewMode === "terminal" ? "bg-accent font-bold text-accent-fg shadow-sm" : "text-text-muted hover:text-text"
                }`}
              >
                <TerminalWindow size={14} weight="bold" />
                <span>Console Log</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void loadNodes();
              }}
              title="Refresh nodes"
              className={btnGhost}
            >
              <ArrowClockwise size={14} className={loading ? "animate-spin" : ""} />
            </button>

            <button
              type="button"
              onClick={() => setOnboardOpen(true)}
              className={btnPrimary}
            >
              <Plus size={14} weight="bold" />
              <span>Onboard Node</span>
            </button>
          </div>
        }
      />

      {probeFeed.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={() => {
                setProbeFeed([]);
                clearProbeProgress();
              }}
              className="text-xs font-mono text-text-muted underline hover:text-text"
            >
              Dismiss live feed
            </button>
          </div>
          <ProbeAgentConsole
            name={probeFeed[probeFeed.length - 1]?.nodeName || probeFeed[probeFeed.length - 1]?.nodeId || "host"}
            events={probeFeed}
            connected={isConnected}
            connectionError={socketError}
          />
        </div>
      )}

      {loading && nodes.length === 0 ? (
        <TableSkeleton rows={4} cols={4} />
      ) : nodes.length === 0 ? (
        <EmptyState
          icon={<HardDrives size={36} />}
          title="No compute nodes enrolled"
          description="You haven't onboarded any server nodes to the cluster yet. Add your first Linux host via SSH."
          action={
            <button type="button" onClick={() => setOnboardOpen(true)} className={btnPrimary}>
              <Plus size={14} weight="bold" />
              <span>Onboard Server Host</span>
            </button>
          }
        />
      ) : viewMode === "grid" ? (
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-2">
          {nodes.map((node) => {
            const m = nodeMetrics(node);
            const statusUpper = node.status.toUpperCase();
            const tone =
              statusUpper === "ONLINE"
                ? "accent"
                : statusUpper === "DEGRADED" || statusUpper === "DRAINING"
                ? "warn"
                : "danger";

            return (
              <div
                key={node.id}
                className="group relative flex flex-col justify-between overflow-hidden rounded-xl border border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)] p-6 shadow-sm transition-all duration-200 hover:border-border-hover hover:shadow-[0_8px_30px_rgba(0,0,0,0.35)]"
              >
                <div>
                  {/* Top Bar of Card */}
                  <div className="flex items-start justify-between gap-3 border-b border-border/50 pb-4 mb-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface border border-border/80 shadow-inner">
                        <HardDrives size={20} className="text-accent" />
                        <span className="absolute -bottom-0.5 -right-0.5">
                          <LivePulse status={node.status} />
                        </span>
                      </div>
                      <div className="min-w-0">
                        <Link
                          href={`/nodes/${node.id}`}
                          className="font-mono text-base font-bold text-text hover:text-accent transition-colors truncate block"
                        >
                          {node.name}
                        </Link>
                        <p className="text-xs text-text-muted truncate">
                          {node.region || "Nigeria"} {node.provider ? `· ${node.provider}` : ""}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Pill tone={tone} dot>
                        {node.status}
                      </Pill>
                      {/* `purpose` classifies the host (public/partner/private/dedicated).
                          Docker vs no-Docker pool is `allowsContainerization`. */}
                      <Pill
                        tone={PURPOSE_TONE[node.purpose ?? "public"] ?? "muted"}
                        className="bg-surface border-border/60"
                      >
                        {PURPOSE_LABEL[node.purpose ?? "public"] ?? "Public"}
                      </Pill>
                      <Pill
                        tone={node.allowsContainerization ? "info" : "muted"}
                        className="bg-surface border-border/60"
                      >
                        {node.allowsContainerization ? "Docker pool" : "No-Docker"}
                      </Pill>
                      {node.isPrivate && (
                        <Pill tone="muted" className="bg-surface border-border/60">
                          Restricted
                        </Pill>
                      )}
                    </div>
                  </div>

                  {/* Node IP & Specs Bar */}
                  <div className="flex flex-wrap items-center gap-2 mb-5">
                    {node.ip && <CopyBadge text={node.ip} label={`IP: ${node.ip}`} />}
                    {node.hostname && <CopyBadge text={node.hostname} label={node.hostname} />}
                    {node.agentVersion && (
                      <span className="rounded bg-surface/70 border border-border/60 px-2 py-0.5 font-mono text-[10px] text-text-muted">
                        agent v{node.agentVersion}
                      </span>
                    )}
                    {node.agentTargetVersion && node.agentTargetVersion !== node.agentVersion && (
                      <span className="rounded border border-accent/50 bg-accent/10 px-2 py-0.5 font-mono text-[10px] text-accent">
                        updating → v{node.agentTargetVersion}
                      </span>
                    )}
                  </div>

                  {/* Resource Gauges */}
                  <div className="space-y-3.5 bg-surface/30 rounded-lg p-3.5 border border-border/50">
                    <Meter
                      label="RAM ALLOCATION"
                      pct={m.ramPct}
                      totalText={`${node.allocatedRamMb ?? 0} / ${node.totalRamMb} MB`}
                    />
                    <Meter
                      label="CPU ALLOCATION"
                      pct={m.cpuPct}
                      totalText={`${node.allocatedCpu ?? 0} / ${node.totalCpu} vCPU`}
                    />
                    <Meter
                      label="STORAGE USED"
                      pct={m.diskPct}
                      totalText={`${node.allocatedStorageGb ?? 0} / ${node.totalStorageGb} GB`}
                    />
                  </div>

                  {/* Heartbeat & Instance count info */}
                  {node.onboardError && statusUpper !== "ONLINE" && (
                    <p className="mt-3 whitespace-pre-wrap rounded-md border border-danger/40 bg-danger/10 p-2 font-mono text-[11px] text-danger">
                      Onboard failed: {node.onboardError}
                    </p>
                  )}

                  {node.deadCapacity && (
                    <p className="mt-3 rounded-md border border-warning/40 bg-warning/10 p-2 text-[11px] text-warning">
                      <strong>Dead capacity:</strong> this node is private with an{" "}
                      <strong>empty allowlist</strong>, so no customer can ever be scheduled onto it.
                      Make it public or add users to the allowlist.
                    </p>
                  )}

                  <div className="mt-4 flex items-center justify-between gap-3 text-xs font-mono text-text-muted">
                    <span className="flex items-center gap-1.5">
                      <Clock size={13} className="text-text-muted/70" />
                      <span>Last heartbeat: {m.heartbeat}</span>
                    </span>
                    <span className="text-right font-semibold text-text">
                      {m.instances} {m.instances === 1 ? "VM running" : "VMs running"}
                      {m.orphans > 0 ? (
                        <span className="ml-2 font-normal text-warning">
                          · {m.orphans} orphan{m.orphans === 1 ? "" : "s"} on host
                        </span>
                      ) : null}
                    </span>
                  </div>
                </div>

                {/* Bottom Action Footer */}
                <div className="mt-6 pt-4 border-t border-border/50 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setActionNode({ node, type: "drain" })}
                      disabled={statusUpper === "DRAINING"}
                      title="Set to DRAINING mode to stop assigning new VMs"
                      className="press rounded-md border border-border/70 bg-surface/40 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted hover:border-warning/50 hover:text-warning disabled:opacity-40"
                    >
                      Drain
                    </button>
                    <button
                      type="button"
                      onClick={() => setActionNode({ node, type: "maintenance" })}
                      disabled={statusUpper === "MAINTENANCE"}
                      title="Set node to maintenance"
                      className="press rounded-md border border-border/70 bg-surface/40 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted hover:border-warning/50 hover:text-warning disabled:opacity-40"
                    >
                      Maintenance
                    </button>
                    <button
                      type="button"
                      onClick={() => void openUpdateAgent(node)}
                      title="Update the node agent binary in place (instances keep running)"
                      className="press rounded-md border border-border/70 bg-surface/40 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted hover:border-accent/50 hover:text-accent"
                    >
                      Update Agent
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRetryOnboard(node)}
                      disabled={statusUpper === "PROVISIONING"}
                      title="Re-run SSH onboard using stored credentials"
                      className={`press rounded-md border px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider transition-colors disabled:opacity-40 ${
                        statusUpper === "FAILED" || node.onboardError
                          ? "border-accent/50 bg-accent/10 text-accent hover:bg-accent/20"
                          : "border-border/70 bg-surface/40 text-text-muted hover:border-accent/50 hover:text-accent"
                      }`}
                    >
                      Retry Onboard
                    </button>
                    <button
                      type="button"
                      onClick={() => setUnboardNode({ node, notes: "" })}
                      disabled={statusUpper === "PROVISIONING" || statusUpper === "DRAINING" || statusUpper === "MAINTENANCE"}
                      title="Permanently remove this node from the cluster (requires zero active instances)"
                      className="press rounded-md border border-danger/50 bg-danger/10 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-danger hover:bg-danger/20 disabled:opacity-40"
                    >
                      <Trash size={10} weight="bold" />
                      <span className="ml-1">Unboard</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrivateToggleNode({ node, notes: "" })}
                      disabled={statusUpper === "PROVISIONING" || statusUpper === "DRAINING" || statusUpper === "MAINTENANCE"}
                      title={node.isPrivate ? "Make node public for customer provisioning" : "Mark node as private/test cluster (excluded from auto-provisioning)"}
                      className={`press rounded-md border px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider transition-colors disabled:opacity-40 ${
                        node.isPrivate
                          ? "border-accent/50 bg-accent/10 text-accent hover:bg-accent/20"
                          : "border-warning/50 bg-warning/10 text-warning hover:bg-warning/20"
                      }`}
                    >
                      {node.isPrivate ? <LockSimpleOpen size={10} weight="bold" /> : <LockSimple size={10} weight="bold" />}
                      <span className="ml-1">{node.isPrivate ? "Public" : "Private"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPurposeNode({ node, notes: "" })}
                      disabled={statusUpper === "PROVISIONING" || statusUpper === "DRAINING" || statusUpper === "MAINTENANCE"}
                      title="Change administrative purpose of this node"
                      className="press rounded-md border border-border/70 bg-surface/40 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted hover:border-border-hover hover:text-text disabled:opacity-40"
                    >
                      <Note size={10} weight="bold" />
                      <span className="ml-1">Purpose</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setContainerizationNode({
                          node,
                          allowsContainerization: !!node.allowsContainerization,
                          notes: "",
                        })
                      }
                      disabled={
                        statusUpper === "PROVISIONING" ||
                        statusUpper === "DRAINING" ||
                        statusUpper === "MAINTENANCE" ||
                        node.runtime === "incus"
                      }
                      title={
                        node.runtime === "incus"
                          ? "Incus nodes stay in the no-Docker pool"
                          : "Switch Docker vs no-Docker pool for this node"
                      }
                      className="press rounded-md border border-border/70 bg-surface/40 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted hover:border-border-hover hover:text-text disabled:opacity-40"
                    >
                      <span className="ml-0">{node.allowsContainerization ? "Docker" : "No-DinD"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAllowlistNode({
                          node,
                          emails: (node.privateAllowUserIds ?? []).join("\n"),
                          notes: "",
                        })
                      }
                      disabled={
                        statusUpper === "PROVISIONING" ||
                        statusUpper === "DRAINING" ||
                        statusUpper === "MAINTENANCE" ||
                        !node.isPrivate
                      }
                      title={
                        !node.isPrivate
                          ? "Only private nodes use an allowlist — make this node private first"
                          : "Manage which users can be auto-scheduled onto this node"
                      }
                      className="press rounded-md border border-border/70 bg-surface/40 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted hover:border-border-hover hover:text-text disabled:opacity-40"
                    >
                      <Users size={10} weight="bold" />
                      <span className="ml-1">Allowlist</span>
                    </button>
                  </div>

                  <Link
                    href={`/nodes/${node.id}`}
                    className="flex items-center gap-1 text-xs font-semibold text-accent hover:text-accent-hover transition-colors"
                  >
                    <span>Node Metrics</span>
                    <ArrowRight size={12} weight="bold" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Terminal View */
        <div className="space-y-4">
          <div className="flex items-center justify-between rounded-lg border border-border/70 bg-surface/40 p-3">
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs font-semibold uppercase text-text-muted">Target Host:</span>
              <select
                value={selectedNode?.id ?? ""}
                onChange={(e) => setSelectedNodeId(e.target.value)}
                className="rounded-md border border-border/80 bg-surface px-3 py-1.5 font-mono text-xs text-text focus:border-accent focus:outline-none"
              >
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name} ({n.ip ?? n.id})
                  </option>
                ))}
              </select>
            </div>
            {selectedNode && (
              <div className="flex items-center gap-2">
                <Pill tone={selectedNode.status === "ONLINE" ? "accent" : "warn"} dot>
                  {selectedNode.status}
                </Pill>
              </div>
            )}
          </div>

          {selectedNode && (
            <div className="space-y-4">
              <ProbeAgentConsole
                name={selectedNode.name}
                events={probeFeed.filter((e) => e.nodeDbId === selectedNode.id || (selectedNode.ip != null && e.nodeId === selectedNode.ip))}
                connected={isConnected}
                connectionError={socketError}
              />
              <NodeTerminal name={selectedNode.name} log={selectedNode.commandLog ?? []} />
            </div>
          )}
        </div>
      )}

      {/* Confirmation Modals for Node Actions */}
      {actionNode && (
        <ConfirmDialog
          open={!!actionNode}
          title={
            actionNode.type === "drain"
              ? `Drain node ${actionNode.node.name}?`
              : actionNode.type === "maintenance"
              ? `Set ${actionNode.node.name} to Maintenance?`
              : `Reconcile containers on ${actionNode.node.name}?`
          }
          body={
            actionNode.type === "drain"
              ? "Existing instances will continue running, but the scheduler will cease placing any new instances onto this machine."
              : actionNode.type === "maintenance"
              ? "Sets the node into maintenance mode. Console tokens and automated tasks for this node will be temporarily paused."
              : "Scans Docker container state on the host and reconciles allocated memory, vCPU, and network bridges."
          }
          confirmLabel={
            actionNode.type === "drain"
              ? "Drain Node"
              : actionNode.type === "maintenance"
              ? "Set Maintenance"
              : "Restart Agent"
          }
          onClose={() => setActionNode(null)}
          onConfirm={() => {
            if (actionNode.type === "drain") void handleDrain(actionNode.node);
            else if (actionNode.type === "maintenance") void handleMaintenance(actionNode.node);
            else if (actionNode.type === "reconcile") void handleReconcile(actionNode.node);
          }}
        />
      )}

      {/* Update Agent modal — in-place binary swap, instances untouched */}
      <Modal
        open={!!updateNode}
        title={`Update agent on ${updateNode?.name ?? ""}`}
        onClose={() => setUpdateNode(null)}
        footer={
          <>
            <button type="button" onClick={() => setUpdateNode(null)} className={btnGhost}>
              Cancel
            </button>
            <button
              type="button"
              disabled={!updateReleaseId || updatingAgent}
              onClick={() => updateNode && void handleUpdateAgent(updateNode, updateReleaseId)}
              className={btnPrimary}
            >
              {updatingAgent ? "Starting…" : "Update Agent"}
            </button>
          </>
        }
      >
        <p className="text-sm text-text-muted">
          The agent downloads the selected release, verifies its sha256, self-checks it and binary-swaps
          itself in place (same PID, same supervisor). Running instances are never stopped or recreated;
          if the new agent fails to report a healthy heartbeat it rolls back to the previous binary
          automatically.
        </p>
        {releases.length === 0 ? (
          <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
            No agent releases uploaded yet. Add one under Agent Releases first.
          </p>
        ) : (
          <div className="space-y-2">
            {releases.map((r) => (
              <label
                key={r.id}
                className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${
                  updateReleaseId === r.id ? "border-accent/60 bg-accent/10" : "border-border/70 bg-surface/40"
                }`}
              >
                <input
                  type="radio"
                  name="agent-release"
                  value={r.id}
                  checked={updateReleaseId === r.id}
                  onChange={() => setUpdateReleaseId(r.id)}
                  className="mt-1"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-text">v{r.version}</span>
                    {r.active && <Pill tone="accent">active</Pill>}
                    {updateNode?.agentVersion === r.version && <Pill tone="muted">running</Pill>}
                  </span>
                  <span className="mt-1 block truncate font-mono text-[10px] text-text-muted">
                    sha256 {r.sha256?.slice(0, 16)}… · {r.fileName ?? "agent binary"}
                    {r.sizeBytes ? ` · ${(r.sizeBytes / 1024 / 1024).toFixed(1)} MB` : ""}
                  </span>
                  {r.notes && <span className="mt-1 block text-xs text-text-muted">{r.notes}</span>}
                </span>
              </label>
            ))}
          </div>
        )}
      </Modal>

      {/* Private/Cluster Toggle Confirmation Modal */}
      {privateToggleNode && (
        <Modal
          open={!!privateToggleNode}
          title={privateToggleNode.node.isPrivate ? `Make ${privateToggleNode.node.name} public?` : `Make ${privateToggleNode.node.name} private/test cluster?`}
          onClose={() => setPrivateToggleNode(null)}
          footer={
            <>
              <button type="button" onClick={() => setPrivateToggleNode(null)} className={btnGhost}>
                Cancel
              </button>
              <button
                type="button"
                disabled={!privateToggleNode.notes.trim() || privateToggleNode.notes.length < 5}
                onClick={() => privateToggleNode && void handlePrivateToggle(privateToggleNode.node, privateToggleNode.notes)}
                className={btnPrimary}
              >
                {privateToggleNode.node.isPrivate ? "Make Public" : "Make Private"}
              </button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-warning/40 bg-warning/10 p-4">
              <p className="text-sm font-semibold text-warning flex items-center gap-2">
                <Warning size={16} weight="bold" />
                {privateToggleNode.node.isPrivate
                  ? "Node will be available for customer provisioning"
                  : "Node will be excluded from automatic customer provisioning"}
              </p>
              <p className="mt-2 text-sm text-text-muted">
                The node <strong className="text-text">{privateToggleNode.node.name}</strong> will be marked as
                {privateToggleNode.node.isPrivate ? "public" : "private/test"}.
                {privateToggleNode.node.isPrivate
                  ? " It will be included in the scheduler pool for automatic customer instance placement."
                  : " It will be excluded from automatic provisioning. Only users on its allowlist can then be scheduled onto it — with an empty allowlist nobody can, so add users before customer deploys are expected to land."}
              </p>
              <ul className="mt-3 list-disc list-inside space-y-1 text-sm text-text-muted">
                {privateToggleNode.node.isPrivate ? (
                  <>
                    <li>Node added to scheduler pool for customer instances</li>
                    <li>Available for automatic capacity allocation</li>
                  </>
                ) : (
                  <>
                    <li>Node excluded from automatic customer provisioning</li>
                    <li>Only allowlisted users can be scheduled onto it</li>
                    <li>Empty allowlist = nobody can be scheduled (dead capacity)</li>
                    <li>Useful for test clusters, reserved hardware, or staging</li>
                  </>
                )}
              </ul>
            </div>
            <div>
              <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                Private Admin Notes (required, min 5 chars)
              </label>
              <textarea
                value={privateToggleNode.notes}
                onChange={(e) => setPrivateToggleNode({ ...privateToggleNode, notes: e.target.value })}
                placeholder="Reason for change, test cluster purpose, ticket reference..."
                rows={3}
                className="w-full rounded-lg border border-border/80 bg-surface/70 px-3 py-2.5 text-sm text-text placeholder:text-text-muted/40 focus:border-accent focus:bg-surface focus:outline-none focus:ring-1 focus:ring-accent/50 transition-all font-mono"
              />
              <p className="mt-1 font-mono text-[10px] text-text-muted">
                {privateToggleNode.notes.length}/5 minimum
              </p>
            </div>
          </div>
        </Modal>
      )}

      {/* Purpose Change Confirmation Modal */}
      {purposeNode && (
        <Modal
          open={!!purposeNode}
          title={`Set purpose for ${purposeNode.node.name}`}
          onClose={() => setPurposeNode(null)}
          footer={
            <>
              <button type="button" onClick={() => setPurposeNode(null)} className={btnGhost}>
                Cancel
              </button>
              <button
                type="button"
                disabled={!purposeNode.notes.trim() || purposeNode.notes.length < 5}
                onClick={() =>
                  purposeNode &&
                  void handleSetPurpose(
                    purposeNode.node,
                    purposeNode.node.purpose ?? "public",
                    purposeNode.notes,
                  )
                }
                className={btnPrimary}
              >
                Save Purpose
              </button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-info/40 bg-info/10 p-4">
              <p className="text-sm font-semibold text-info flex items-center gap-2">
                <Note size={16} weight="bold" />
                Administrative purpose
              </p>
              <p className="mt-2 text-sm text-text-muted">
                The node <strong className="text-text">{purposeNode.node.name}</strong> is currently{" "}
                <span className="font-mono">{PURPOSE_LABEL[purposeNode.node.purpose ?? "public"] ?? "public"}</span>.
                Choose what this host is used for:
              </p>
              <ul className="mt-3 list-disc list-inside space-y-1 text-sm text-text-muted">
                <li>
                  <strong className="text-text">Public</strong> — general pool; any customer instance may be scheduled here.
                </li>
                <li>
                  <strong className="text-text">Partner</strong> — reserved for partner users; instances tagged with partnerId for billing.
                </li>
                <li>
                  <strong className="text-text">Private</strong> — reserved for your platform's own users (allowlisted).
                </li>
                <li>
                  <strong className="text-text">Dedicated</strong> — single customer / reserved host.
                  Docker vs no-Docker is set separately with the pool toggle.
                </li>
              </ul>
            </div>
            <div className="space-y-2">
              <label className="block font-mono text-[11px] font-bold uppercase tracking-wider text-text-muted">
                Purpose
              </label>
              <select
                value={purposeNode.node.purpose ?? "public"}
                onChange={(e) =>
                  setPurposeNode({
                    ...purposeNode,
                    node: { ...purposeNode.node, purpose: e.target.value as string },
                  })
                }
                className="w-full rounded-sm border border-border bg-surface px-3 py-2 text-sm font-mono focus:border-accent focus:outline-none"
              >
                <option value="public">Public — general customer pool</option>
                <option value="partner">Partner — reserved for partner users</option>
                <option value="private">Private — platform internal use</option>
                <option value="dedicated">Dedicated — single customer</option>
              </select>
            </div>
            <div>
              <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                Private Admin Notes (required, min 5 chars)
              </label>
              <textarea
                value={purposeNode.notes}
                onChange={(e) => setPurposeNode({ ...purposeNode, notes: e.target.value })}
                placeholder="Reason for purpose change, partner name, ticket reference..."
                rows={3}
                className="w-full rounded-lg border border-border/80 bg-surface/70 px-3 py-2.5 text-sm text-text placeholder:text-text-muted/40 focus:border-accent focus:bg-surface focus:outline-none focus:ring-1 focus:ring-accent/50 transition-all font-mono"
              />
              <p className="mt-1 font-mono text-[10px] text-text-muted">
                {purposeNode.notes.length}/5 minimum
              </p>
            </div>
          </div>
        </Modal>
      )}

      {containerizationNode && (
        <Modal
          open={!!containerizationNode}
          title={`Docker pool for ${containerizationNode.node.name}`}
          onClose={() => setContainerizationNode(null)}
          footer={
            <>
              <button type="button" onClick={() => setContainerizationNode(null)} className={btnGhost}>
                Cancel
              </button>
              <button
                type="button"
                disabled={!containerizationNode.notes.trim() || containerizationNode.notes.length < 5}
                onClick={() =>
                  containerizationNode &&
                  void handleSetContainerization(
                    containerizationNode.node,
                    containerizationNode.allowsContainerization,
                    containerizationNode.notes,
                  )
                }
                className={btnPrimary}
              >
                Save pool
              </button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-info/40 bg-info/10 p-4">
              <p className="text-sm font-semibold text-info">Docker vs no-Docker pool</p>
              <p className="mt-2 text-sm text-text-muted">
                Docker-enabled clusters and no-Docker clusters never share a node. Changing the pool
                re-syncs the agent so DinD caps match.
              </p>
            </div>
            <label className="flex items-start gap-3 rounded-sm border border-border p-3">
              <input
                type="checkbox"
                className="mt-1 accent-accent"
                checked={containerizationNode.allowsContainerization}
                onChange={(e) =>
                  setContainerizationNode({
                    ...containerizationNode,
                    allowsContainerization: e.target.checked,
                  })
                }
              />
              <span className="min-w-0 flex-1 text-sm text-text-muted">
                <span className="block font-semibold text-text">Allow Docker / DinD on this node</span>
                On = only Docker plans. Off = only no-Docker plans.
              </span>
            </label>
            <div>
              <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                Private Admin Notes (required, min 5 chars)
              </label>
              <textarea
                value={containerizationNode.notes}
                onChange={(e) =>
                  setContainerizationNode({ ...containerizationNode, notes: e.target.value })
                }
                placeholder="Why this node is Docker or no-Docker..."
                rows={3}
                className="w-full rounded-lg border border-border/80 bg-surface/70 px-3 py-2.5 text-sm text-text placeholder:text-text-muted/40 focus:border-accent focus:bg-surface focus:outline-none focus:ring-1 focus:ring-accent/50 transition-all font-mono"
              />
              <p className="mt-1 font-mono text-[10px] text-text-muted">
                {containerizationNode.notes.length}/5 minimum
              </p>
            </div>
          </div>
        </Modal>
      )}

      {/* Allowlist Management Modal */}
      {allowlistNode && (
        <Modal
          open={!!allowlistNode}
          title={`Manage allowlist for ${allowlistNode.node.name}`}
          onClose={() => setAllowlistNode(null)}
          footer={
            <>
              <button type="button" onClick={() => setAllowlistNode(null)} className={btnGhost}>
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  !allowlistNode.emails.trim() ||
                  !allowlistNode.notes.trim() ||
                  allowlistNode.notes.length < 5
                }
                onClick={() =>
                  allowlistNode &&
                  void handleSetAllowlist(allowlistNode.node, allowlistNode.emails, allowlistNode.notes)
                }
                className={btnPrimary}
              >
                Save Allowlist
              </button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-warning/40 bg-warning/10 p-4">
              <p className="text-sm font-semibold text-warning flex items-center gap-2">
                <Users size={16} weight="bold" />
                User allowlist
              </p>
              <p className="mt-2 text-sm text-text-muted">
                Only users in this list can be auto-scheduled onto{" "}
                <strong className="text-text">{allowlistNode.node.name}</strong>.
                Enter one email address per line or comma-separated.
              </p>
              <ul className="mt-3 list-disc list-inside space-y-1 text-sm text-text-muted">
                <li>Users must already have a NairaCloud account</li>
                <li>Empty list = no users can be auto-scheduled — the node becomes dead capacity</li>
                <li>
                  Setting an allowlist automatically marks the node as <strong className="text-text">private</strong>
                </li>
              </ul>
            </div>
            <div>
              <label className="block font-mono text-[11px] font-bold uppercase tracking-wider text-text-muted">
                Allowed user emails
              </label>
              <textarea
                value={allowlistNode.emails}
                onChange={(e) => setAllowlistNode({ ...allowlistNode, emails: e.target.value })}
                placeholder="partner@example.com\ncustomer@example.com"
                rows={6}
                className="w-full rounded-lg border border-border/80 bg-surface/70 px-3 py-2.5 text-sm text-text placeholder:text-text-muted/40 focus:border-accent focus:bg-surface focus:outline-none focus:ring-1 focus:ring-accent/50 transition-all font-mono"
              />
              <p className="mt-1 font-mono text-[10px] text-text-muted">
                {(() => {
                  const list = allowlistNode.emails.split(/[,\n]+/).map((e) => e.trim()).filter(Boolean);
                  return list.length === 0 ? "0 users" : `${list.length} user(s)`;
                })()}
              </p>
            </div>
            <div>
              <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                Private Admin Notes (required, min 5 chars)
              </label>
              <textarea
                value={allowlistNode.notes}
                onChange={(e) => setAllowlistNode({ ...allowlistNode, notes: e.target.value })}
                placeholder="Partner name, allowed customers, ticket reference..."
                rows={3}
                className="w-full rounded-lg border border-border/80 bg-surface/70 px-3 py-2.5 text-sm text-text placeholder:text-text-muted/40 focus:border-accent focus:bg-surface focus:outline-none focus:ring-1 focus:ring-accent/50 transition-all font-mono"
              />
              <p className="mt-1 font-mono text-[10px] text-text-muted">
                {allowlistNode.notes.length}/5 minimum
              </p>
            </div>
          </div>
        </Modal>
      )}

      {/* SSH Onboard Modal */}
      <OnboardModal
        open={onboardOpen}
        onClose={() => setOnboardOpen(false)}
        onDone={() => void loadNodes()}
        liveEvents={probeFeed}
        liveConnected={isConnected}
        liveError={socketError}
      />

      {/* Unboard Node Confirmation Modal */}
      {unboardNode && (
        <Modal
          open={!!unboardNode}
          title={`Unboard ${unboardNode.node.name}?`}
          onClose={() => setUnboardNode(null)}
          footer={
            <>
              <button type="button" onClick={() => setUnboardNode(null)} className={btnGhost}>
                Cancel
              </button>
              <button
                type="button"
                disabled={!unboardNode.notes.trim() || unboardNode.notes.length < 5}
                onClick={() => unboardNode && void handleUnboard(unboardNode.node, unboardNode.notes)}
                className={btnPrimary}
              >
                Unboard Node
              </button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-warning/40 bg-warning/10 p-4">
              <p className="text-sm font-semibold text-warning flex items-center gap-2">
                <Warning size={16} weight="bold" />
                This action is irreversible
              </p>
              <p className="mt-2 text-sm text-text-muted">
                The node <strong className="text-text">{unboardNode.node.name}</strong> will be permanently
                removed from the control plane. A backup snapshot of its metadata and instances will be
                created and stored in S3 before deletion.
              </p>
              <ul className="mt-3 list-disc list-inside space-y-1 text-sm text-text-muted">
                <li>All node capacity records will be deleted</li>
                <li>Agent SSH credentials will be purged</li>
                <li>Node will no longer appear in scheduling</li>
                <li>Requires zero active instances on the node</li>
              </ul>
            </div>
            <div>
              <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                Private Admin Notes (required, min 5 chars)
              </label>
              <textarea
                value={unboardNode.notes}
                onChange={(e) => setUnboardNode({ ...unboardNode, notes: e.target.value })}
                placeholder="Reason for unboarding, migration details, ticket reference..."
                rows={3}
                className="w-full rounded-lg border border-border/80 bg-surface/70 px-3 py-2.5 text-sm text-text placeholder:text-text-muted/40 focus:border-accent focus:bg-surface focus:outline-none focus:ring-1 focus:ring-accent/50 transition-all font-mono"
              />
              <p className="mt-1 font-mono text-[10px] text-text-muted">
                {unboardNode.notes.length}/5 minimum
              </p>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
