"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHead, Pill, Meter, RTable, btnGhost, btnPrimary } from "@/components/ui";
import { Modal } from "@/components/modal";
import { NodeTerminal } from "@/components/node-terminal";
import { ProbeAgentConsole } from "@/components/probe-agent-console";
import { api } from "@/lib/api";
import { eventMatchesNode, useRealtime } from "@/hooks/use-realtime";
import { Users, Warning } from "@phosphor-icons/react";

type HeartbeatMeta = {
  cpuPct?: number;
  ramUsedMb?: number;
  diskUsedGb?: number;
  networkMbps?: number;
  instanceCount?: number;
  agentInstanceCount?: number;
  orphanInstanceCount?: number;
};

type Node = {
  id: string;
  name: string;
  status: string;
  region: string;
  hostname?: string | null;
  ip?: string | null;
  agentVersion?: string | null;
  /** docker (default) or incus (secure controlled). */
  runtime?: "docker" | "incus" | null;
  totalCpu: number;
  totalRamMb: number;
  totalStorageGb: number;
  allocatedCpu: number;
  allocatedRamMb: number;
  allocatedStorageGb: number;
  lastHeartbeatAt?: string | null;
  lastHeartbeatMeta?: HeartbeatMeta | null;
  commandLog?: { at?: string; stage?: string; cmd: string; out: string; code: number }[] | null;
  onboardError?: string | null;
  isPrivate?: boolean;
  purpose?: string;
  privateAllowUserIds?: string[];
  /** Derived server-side: private node with an empty allowlist = dead capacity. */
  deadCapacity?: boolean;
  allowlistSize?: number;
};

type Instance = {
  id: string;
  hostname: string;
  ownerId?: string;
  userId?: string;
  plan?: string | { id?: string; name?: string; slug?: string } | null;
  status: string;
  ip?: string;
  nodeId?: string;
  os?: string;
  createdAt?: string;
  usage?: { cpu: number; ram: number; disk: number };
};

const STATUS_TONE: Record<string, "accent" | "warn" | "danger" | "info" | "muted"> = {
  Running: "accent",
  Stopped: "muted",
  Error: "danger",
  Suspended: "warn",
  Creating: "info",
};

function pctOrNull(used: number | undefined, total: number | undefined): number | null {
  if (used == null || total == null || total <= 0) return null;
  return Math.round((used / total) * 100);
}

export default function NodeDetailPage() {
  const params = useParams<{ id: string }>();
  const [node, setNode] = useState<Node | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [onNode, setOnNode] = useState<Instance[]>([]);
  const [allowlistOpen, setAllowlistOpen] = useState(false);
  const [allowlistEmails, setAllowlistEmails] = useState("");
  const [allowlistNotes, setAllowlistNotes] = useState("");
  const { isConnected, probeProgress, error: socketError } = useRealtime();
  const liveEvents = node ? probeProgress.filter((e) => eventMatchesNode(e, node)) : [];
  const completes = liveEvents.filter((e) => e.step === "complete").length;

  useEffect(() => {
    const load = async () => {
      try {
        // Proactively refresh CSRF token to ensure mutating requests work
        await api().post("/v1/auth/refresh", {}).catch(() => {});
        const n = await api().get(`/v1/admin/nodes/${params.id}`) as Node;
        setNode(n ?? null);
        const insts = await api().get("/v1/admin/instances") as { items: Instance[]; meta: { page: number; limit: number; total: number } };
        setOnNode((insts.items ?? []).filter((i) => i.nodeId === params.id));
      } catch (err) {
        console.error("Failed to load node", err);
      } finally {
        setLoaded(true);
      }
    };
    void load();
  }, [params.id, completes]);

  useEffect(() => {
    if (node?.status !== "PROVISIONING") return;
    const timer = setInterval(() => {
      void api().get(`/v1/admin/nodes/${params.id}`).then((n) => setNode(n as Node)).catch(() => undefined);
    }, 4000);
    return () => clearInterval(timer);
  }, [node?.status, params.id]);

  const handleSetAllowlist = async () => {
    const emailList = allowlistEmails
      .split(/[,\n]+/)
      .map((e) => e.trim())
      .filter(Boolean);
    try {
      await api().post<{ emails: string[]; privateAllowUserIds: string[]; isPrivate: boolean }>(
        `/v1/admin/nodes/${params.id}/private-allowlist`,
        { emails: emailList, notes: allowlistNotes },
      );
      toast.success(`Allowlist updated (${emailList.length} user(s))`);
      setAllowlistOpen(false);
      setAllowlistEmails("");
      setAllowlistNotes("");
      void api().get(`/v1/admin/nodes/${params.id}`).then((n) => setNode(n as Node)).catch(() => undefined);
    } catch (err: any) {
      toast.error(err?.message || "Failed to update allowlist");
    }
  };

  if (!loaded) {
    return (
      <div className="space-y-4">
        <PageHead title="Node" sub="Loading host…" />
      </div>
    );
  }

  if (!node) {
    return (
      <div className="space-y-4">
        <PageHead title="Node not found" />
        <p className="text-sm text-text-muted">We could not find that node. <Link href="/nodes" className="text-accent hover:underline">Back to Nodes.</Link></p>
      </div>
    );
  }

  const meta = node.lastHeartbeatMeta ?? {};
  // Bars follow platform allocation (DB), not orphan containers still on the host.
  const cpuPct = pctOrNull(node.allocatedCpu, node.totalCpu) ?? (meta.cpuPct != null ? Math.round(meta.cpuPct) : null);
  const ramPct = pctOrNull(node.allocatedRamMb, node.totalRamMb) ?? pctOrNull(meta.ramUsedMb, node.totalRamMb);
  const diskPct = pctOrNull(node.allocatedStorageGb, node.totalStorageGb) ?? pctOrNull(meta.diskUsedGb, node.totalStorageGb);
  const heartbeat = node.lastHeartbeatAt
    ? new Date(node.lastHeartbeatAt).toLocaleString("en-NG", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "—";
  const platformInstances = meta.instanceCount ?? onNode.length;
  const orphans = meta.orphanInstanceCount ?? 0;

  const extras: [string, string][] = [
    ["CPU allocated", `${node.allocatedCpu} / ${node.totalCpu}`],
    ["RAM allocated", `${node.allocatedRamMb} / ${node.totalRamMb} MB`],
    ["Storage allocated", `${node.allocatedStorageGb} / ${node.totalStorageGb} GB`],
    ["Platform instances", String(platformInstances)],
  ];
  if (orphans > 0) {
    extras.push(["Orphan containers on host", String(orphans)]);
  }
  if (meta.networkMbps != null) extras.push(["Network", `${meta.networkMbps} Mbps`]);
  if (meta.cpuPct == null && node.allocatedCpu === 0 && node.allocatedRamMb === 0) {
    extras.push(["Cluster load", "None (no platform instances)"]);
  }

  return (
    <div className="space-y-8">
      <PageHead
        title={node.name}
        sub={`${node.hostname ?? node.region} · agent ${node.agentVersion ?? "—"} · heartbeat ${heartbeat}`}
        actions={
          <div className="flex items-center gap-2">
            <Pill tone={node.runtime === "incus" ? "info" : "muted"}>
              {node.runtime === "incus" ? "Incus (secure)" : "Docker"}
            </Pill>
            <Pill tone={node.status === "ONLINE" ? "accent" : node.status === "DEGRADED" ? "warn" : node.status === "OFFLINE" ? "danger" : "muted"}>{node.status}</Pill>
            <Pill
              tone={
                node.purpose === "partner"
                  ? "purple"
                  : node.purpose === "dedicated"
                  ? "info"
                  : node.purpose === "private"
                  ? "muted"
                  : "accent"
              }
              className="bg-surface border-border/60"
            >
              {node.purpose === "partner"
                ? "Partner"
                : node.purpose === "dedicated"
                ? "Dedicated"
                : node.purpose === "private"
                ? "Private"
                : "Public"}
            </Pill>
            {node.isPrivate && (
              <Pill tone="muted" className="bg-surface border-border/60">
                Restricted
              </Pill>
            )}
          </div>
        }
      />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
        <div className="min-w-0 space-y-8">
          <section aria-label="Cluster capacity" className="rounded-md border border-border bg-surface p-6">
            <h2 className="font-semibold">Cluster capacity</h2>
            <p className="mt-1 text-xs text-text-muted">Platform instances only. Orphan Docker guests on the host are listed separately below.</p>
            <div className="mt-4 max-w-md space-y-3">
              {cpuPct != null ? <Meter label="CPU" pct={cpuPct} /> : (
                <p className="text-sm text-text-muted">CPU — Not reported</p>
              )}
              {ramPct != null ? <Meter label="RAM" pct={ramPct} /> : (
                <p className="text-sm text-text-muted">RAM — Not reported</p>
              )}
              {diskPct != null ? <Meter label="Storage" pct={diskPct} /> : (
                <p className="text-sm text-text-muted">Storage — Not reported</p>
              )}
            </div>
            <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
              {extras.map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-text-muted">{k}</dt>
                  <dd className="mt-0.5 font-mono tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section aria-label="Instances on node">
            <h2 className="mb-3 font-semibold">Instances on node ({onNode.length})</h2>
            <RTable
              head={["Hostname", "Owner", "Plan", "Status", "IP", "Created"]}
              rows={onNode.map((i) => {
                const owner = i.ownerId ?? i.userId;
                const planLabel =
                  typeof i.plan === "string"
                    ? i.plan
                    : i.plan?.name ?? i.plan?.slug ?? i.plan?.id ?? "—";
                return [
                  { v: <Link href={`/instances/${i.id}`} className="font-mono text-sm hover:text-accent">{i.hostname}</Link> },
                  { v: <span className="text-sm">{owner ? String(owner).replace(/^c_/, "") : "—"}</span> },
                  { v: <span className="font-mono text-sm">{planLabel}</span> },
                  { v: <Pill tone={STATUS_TONE[i.status] ?? "muted"}>{String(i.status ?? "unknown").toLowerCase()}</Pill> },
                  { v: <span className="font-mono text-sm">{i.ip || "—"}</span> },
                  { v: <span className="text-sm text-text-muted">{i.createdAt ? new Date(i.createdAt).toLocaleDateString("en-NG") : "—"}</span> },
                ];
              })}
            />
          </section>

          {node.deadCapacity && (
            <section aria-label="Dead capacity warning" className="rounded-md border border-warning/40 bg-warning/10 p-4">
              <p className="flex items-center gap-2 text-sm font-semibold text-warning">
                <Warning size={16} weight="bold" />
                Dead capacity
              </p>
              <p className="mt-2 text-sm text-text-muted">
                This node is private with an <strong className="text-text">empty allowlist</strong>. The scheduler
                excludes it for every user, so its {node.totalCpu} vCPU / {node.totalRamMb} MB /{" "}
                {node.totalStorageGb} GB can never be used by a customer. Make it public, or add users to the
                allowlist below.
              </p>
            </section>
          )}

          <section aria-label="User allowlist">
            <h2 className="mb-3 font-semibold">User Allowlist</h2>
            {!node.isPrivate ? (
              <p className="text-sm text-text-muted">
                This node is <strong className="text-text">public</strong> — every customer may be scheduled onto
                it, so no allowlist applies. Make it private to restrict placement.
              </p>
            ) : (
              <div className="rounded-lg border border-border/70 bg-surface/40 p-4">
                {(node.privateAllowUserIds ?? []).length === 0 ? (
                  <p className="text-sm text-warning">
                    No users are allowlisted on this node — nobody can be scheduled onto it.
                  </p>
                ) : (
                  <ul className="space-y-1 text-sm text-text-muted font-mono">
                    {(node.privateAllowUserIds ?? []).map((uid) => (
                      <li key={uid} className="flex items-center gap-2">
                        <Users size={12} className="text-text-muted" />
                        <span className="truncate">{uid}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setAllowlistEmails((node.privateAllowUserIds ?? []).join("\n"));
                    setAllowlistOpen(true);
                  }}
                  className="mt-3 press rounded-sm border border-border px-3 py-1.5 text-xs font-semibold uppercase tracking-wider hover:bg-surface hover:text-info transition-colors"
                >
                  Manage Allowlist
                </button>
              </div>
            )}
          </section>
        </div>

        <aside aria-label="Groq probe agent" className="space-y-4 lg:sticky lg:top-6">
          {node.onboardError && (node.status || "").toUpperCase() !== "ONLINE" && (
            <div className="rounded-md border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
              <p className="font-semibold">Onboard failed</p>
              <p className="mt-1 whitespace-pre-wrap font-mono text-xs">{node.onboardError}</p>
            </div>
          )}
          <ProbeAgentConsole name={node.name} events={liveEvents} connected={isConnected} connectionError={socketError} />
          <NodeTerminal name={node.name} log={node.commandLog ?? null} />
        </aside>
      </div>

      {/* Allowlist Management Modal */}
      {allowlistOpen && (
        <Modal
          open={allowlistOpen}
          title={`Manage allowlist for ${node?.name}`}
          onClose={() => setAllowlistOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setAllowlistOpen(false)} className={btnGhost}>
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  !allowlistEmails.trim() ||
                  !allowlistNotes.trim() ||
                  allowlistNotes.length < 5
                }
                onClick={handleSetAllowlist}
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
                <strong className="text-text">{node?.name}</strong>. Enter one email per line or comma-separated.
              </p>
            </div>
            <div>
              <label className="block font-mono text-[11px] font-bold uppercase tracking-wider text-text-muted">
                Allowed user emails
              </label>
              <textarea
                value={allowlistEmails}
                onChange={(e) => setAllowlistEmails(e.target.value)}
                placeholder="partner@example.com\ncustomer@example.com"
                rows={6}
                className="w-full rounded-lg border border-border/80 bg-surface/70 px-3 py-2.5 text-sm text-text placeholder:text-text-muted/40 focus:border-accent focus:bg-surface focus:outline-none focus:ring-1 focus:ring-accent/50 transition-all font-mono"
              />
              <p className="mt-1 font-mono text-[10px] text-text-muted">
                {(() => {
                  const list = allowlistEmails.split(/[,\n]+/).map((e) => e.trim()).filter(Boolean);
                  return list.length === 0 ? "0 users" : `${list.length} user(s)`;
                })()}
              </p>
            </div>
            <div>
              <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                Private Admin Notes (required, min 5 chars)
              </label>
              <textarea
                value={allowlistNotes}
                onChange={(e) => setAllowlistNotes(e.target.value)}
                placeholder="Partner name, allowed customers, ticket reference..."
                rows={3}
                className="w-full rounded-lg border border-border/80 bg-surface/70 px-3 py-2.5 text-sm text-text placeholder:text-text-muted/40 focus:border-accent focus:bg-surface focus:outline-none focus:ring-1 focus:ring-accent/50 transition-all font-mono"
              />
              <p className="mt-1 font-mono text-[10px] text-text-muted">
                {allowlistNotes.length}/5 minimum
              </p>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
