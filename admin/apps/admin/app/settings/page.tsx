"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { GearSix, CheckCircle, Warning, ShieldCheck, ArrowsClockwise } from "@phosphor-icons/react";
import { PageHead, Pill, Field, inputCls, selectCls, btnGhost, btnPrimary } from "@/components/ui";
import { api } from "@/lib/api";

function normalizeSettings(data: unknown): Record<string, unknown> {
  if (!data) return {};
  if (Array.isArray(data)) {
    const obj: Record<string, unknown> = {};
    for (const item of data) {
      if (item && typeof item === "object" && "key" in item) {
        obj[item.key] = item.value;
      }
    }
    return obj;
  }
  return data as Record<string, unknown>;
}

/** ISO timestamp → the local value a datetime-local input expects. */
function toDatetimeLocal(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);

  const loadSettings = async () => {
    try {
      const data = await api().get("/v1/admin/settings");
      setSettings(normalizeSettings(data));
    } catch (err) {
      console.error("Failed to load settings", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, []);

  const maintenanceMode =
    Boolean(settings.maintenance_mode) || Boolean(settings.maintenanceBanner);
  const maintenanceMessage =
    (settings.maintenanceMessage as string) ||
    (settings.maintenance_message as string) ||
    "Scheduled infrastructure maintenance in progress. VM provisioning will resume shortly.";
  const freeTierSignup =
    settings.freeTierSignup !== undefined
      ? Boolean(settings.freeTierSignup)
      : settings.free_tier_signup !== undefined
      ? Boolean(settings.free_tier_signup)
      : true;
  const capacityReservePct =
    Number(settings.capacityReservePct ?? settings.capacity_reserve_pct ?? 10);
  const noticeEnabled =
    settings.provisioning_notice_enabled !== undefined
      ? Boolean(settings.provisioning_notice_enabled)
      : true;
  const noticeTitle =
    typeof settings.provisioning_notice_title === "string"
      ? settings.provisioning_notice_title
      : "Infrastructure is being prepared";
  const noticeMessage =
    typeof settings.provisioning_notice_message === "string"
      ? settings.provisioning_notice_message
      : "We'll notify you when instance provisioning opens.";
  const noticeDeadline =
    typeof settings.provisioning_notice_deadline === "string"
      ? toDatetimeLocal(settings.provisioning_notice_deadline)
      : "";
  const pageAccess = (settings.dashboard_page_access as Record<string, boolean>) ?? {};
  const actionAccess = (settings.dashboard_action_access as Record<string, boolean>) ?? {};
  const pages = [["overview", "Overview"], ["instances", "Instances"], ["instances.create", "Create instance"], ["migrations", "Migrations"], ["ssh-keys", "SSH keys"], ["api-keys", "API keys"], ["billing", "Billing"], ["support", "Support"], ["referrals", "Referrals"], ["usage", "Usage"], ["settings", "Settings"]] as const;
  const actions = [["instances.create", "Create instance"], ["migrations.create", "Create migration"], ["ssh-keys.create", "Add SSH key"], ["api-keys.create", "Create API key"], ["billing.top-up", "Top up wallet"], ["support.create", "Create support ticket"]] as const;

  const [maintenanceMsg, setMaintenanceMsg] = useState(maintenanceMessage);
  const [reservePct, setReservePct] = useState(capacityReservePct);
  const [noticeTitleInput, setNoticeTitleInput] = useState(noticeTitle);
  const [noticeMessageInput, setNoticeMessageInput] = useState(noticeMessage);
  const [noticeDeadlineInput, setNoticeDeadlineInput] = useState(noticeDeadline);

  useEffect(() => {
    setMaintenanceMsg(maintenanceMessage);
  }, [maintenanceMessage]);

  useEffect(() => {
    setReservePct(capacityReservePct);
  }, [capacityReservePct]);

  useEffect(() => {
    setNoticeTitleInput(noticeTitle);
    setNoticeMessageInput(noticeMessage);
    setNoticeDeadlineInput(noticeDeadline);
  }, [noticeTitle, noticeMessage, noticeDeadline]);

  const savePatch = async (patch: Record<string, unknown>, label: string) => {
    try {
      await api().patch("/v1/admin/settings", patch);
      setSettings((prev) => ({ ...prev, ...patch }));
      toast.success(label, {
        description: "Configuration synchronized across cluster control plane.",
      });
    } catch (err) {
      toast.error("Failed to save configuration switch");
    }
  };

  const saveNotice = (enabled: boolean) => {
    const parsed = noticeDeadlineInput ? new Date(noticeDeadlineInput) : null;
    const deadline = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : "";
    void savePatch(
      {
        provisioning_notice_enabled: enabled,
        provisioning_notice_title: noticeTitleInput,
        provisioning_notice_message: noticeMessageInput,
        provisioning_notice_deadline: deadline,
      },
      enabled ? "Provisioning notice saved" : "Provisioning notice removed"
    );
  };

  const saveAccess = (key: "dashboard_page_access" | "dashboard_action_access", id: string, enabled: boolean) => {
    void savePatch({ [key]: { ...((settings[key] as Record<string, boolean>) ?? {}), [id]: enabled } }, "Dashboard access updated");
  };

  return (
    <div className="space-y-6">
      <PageHead
        title="Global Control Switches"
        sub="Global cluster configuration. Toggles here directly dictate customer provisioning capacity, marketing banners, and cluster-wide reservation buffers."
        actions={
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void loadSettings();
            }}
            className={btnGhost}
          >
            <ArrowsClockwise size={14} className={loading ? "animate-spin" : ""} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        }
      />

      <div className="space-y-6">
        {/* Maintenance Mode */}
        <section
          aria-label="Maintenance mode"
          className="rounded-xl border border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)] p-6 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/50 pb-5 mb-5">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <h2 className="font-bold text-text text-base">Cluster Maintenance Mode</h2>
                {maintenanceMode && (
                  <Pill tone="warn" dot>
                    ACTIVE ON PRODUCTION
                  </Pill>
                )}
              </div>
              <p className="max-w-2xl text-xs text-text-muted leading-relaxed">
                Renders the global maintenance banner on customer apps and temporarily blocks new VM provisionings.
                Existing VMs remain running without disruption.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={maintenanceMode}
              onClick={() => {
                const nextVal = !maintenanceMode;
                void savePatch(
                  { maintenance_mode: nextVal, maintenanceBanner: nextVal },
                  nextVal ? "Maintenance mode activated" : "Maintenance mode deactivated"
                );
              }}
              className={`press relative h-6 w-11 rounded-full transition-colors shadow-inner cursor-pointer ${
                maintenanceMode ? "bg-accent" : "bg-border/80"
              }`}
            >
              <span
                aria-hidden
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-bg shadow-sm transition-transform ${
                  maintenanceMode ? "translate-x-[22px]" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <div>
              <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                Public Announcement Banner Text
              </label>
              <input
                value={maintenanceMsg}
                onChange={(e) => setMaintenanceMsg(e.target.value)}
                placeholder="Scheduled hardware maintenance..."
                className={inputCls}
              />
            </div>
            <div className="sm:self-end">
              <button
                type="button"
                onClick={() =>
                  void savePatch(
                    { maintenanceMessage: maintenanceMsg, maintenance_message: maintenanceMsg },
                    "Maintenance message saved"
                  )
                }
                className={btnPrimary}
              >
                Save Announcement
              </button>
            </div>
          </div>
        </section>

        {/* Dashboard Banner */}
        <section
          aria-label="Dashboard banner"
          className="rounded-xl border border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)] p-6 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/50 pb-5 mb-5">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <h2 className="font-bold text-text text-base">Dashboard Banner</h2>
                {!noticeEnabled && <Pill tone="warn">HIDDEN</Pill>}
              </div>
              <p className="max-w-2xl text-xs text-text-muted leading-relaxed">
                Add, edit, or remove the banner shown on every customer dashboard page. The optional
                deadline adds a live countdown.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={noticeEnabled}
              onClick={() => saveNotice(!noticeEnabled)}
              className={`press relative h-6 w-11 rounded-full transition-colors shadow-inner cursor-pointer ${
                noticeEnabled ? "bg-accent" : "bg-border/80"
              }`}
            >
              <span
                aria-hidden
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-bg shadow-sm transition-transform ${
                  noticeEnabled ? "translate-x-[22px]" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>

          <div className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                  Banner title
                </label>
                <input
                  value={noticeTitleInput}
                  onChange={(e) => setNoticeTitleInput(e.target.value)}
                  placeholder="Infrastructure is being prepared"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                  Banner message
                </label>
                <input
                  value={noticeMessageInput}
                  onChange={(e) => setNoticeMessageInput(e.target.value)}
                  placeholder="We'll notify you when instance provisioning opens."
                  className={inputCls}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
              <div>
                <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
                  Countdown deadline (optional)
                </label>
                <input
                  type="datetime-local"
                  value={noticeDeadlineInput}
                  onChange={(e) => setNoticeDeadlineInput(e.target.value)}
                  className={inputCls}
                />
                <p className="mt-1.5 text-[11px] text-text-muted">
                  Leave empty to hide the countdown. The banner itself stays until you remove it.
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <button type="button" onClick={() => saveNotice(true)} className={btnPrimary}>
                  Save Banner
                </button>
                <button type="button" onClick={() => saveNotice(false)} className={btnGhost}>
                  Remove Banner
                </button>
              </div>
            </div>
          </div>
        </section>

        <section aria-label="Dashboard access controls" className="rounded-xl border border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)] p-6 shadow-sm">
          <h2 className="mb-1 font-bold text-text text-base">Customer Dashboard Access</h2>
          <p className="mb-5 text-xs text-text-muted">Disable a page to hide it from navigation and block customer access. Disable an action to remove its primary button.</p>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-text-muted">Pages</h3>
          <div className="grid gap-2 sm:grid-cols-2">{pages.map(([id, label]) => <label key={id} className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2 text-sm"><span>{label}</span><input type="checkbox" aria-label={`${label} page enabled`} checked={pageAccess[id] !== false} onChange={(e) => saveAccess("dashboard_page_access", id, e.target.checked)} /></label>)}</div>
          <h3 className="mb-2 mt-5 text-xs font-bold uppercase tracking-wider text-text-muted">Primary actions</h3>
          <div className="grid gap-2 sm:grid-cols-2">{actions.map(([id, label]) => <label key={id} className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2 text-sm"><span>{label}</span><input type="checkbox" aria-label={`${label} enabled`} checked={actionAccess[id] !== false} onChange={(e) => saveAccess("dashboard_action_access", id, e.target.checked)} /></label>)}</div>
        </section>

        {/* Free Tier Switch */}
        <section
          aria-label="Free tier switch"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)] p-6 shadow-sm"
        >
          <div>
            <div className="flex items-center gap-2 mb-1">
              <h2 className="font-bold text-text text-base">Free Tier Sandbox Signups</h2>
              {!freeTierSignup && <Pill tone="warn">DISABLED</Pill>}
            </div>
            <p className="max-w-2xl text-xs text-text-muted leading-relaxed">
              When toggled off, new user signups only present paid plans (Starter, Basic, Standard, Pro). Existing free tier
              instances will remain online.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={freeTierSignup}
            onClick={() => {
              const nextVal = !freeTierSignup;
              void savePatch(
                { freeTierSignup: nextVal, free_tier_signup: nextVal },
                nextVal ? "Free tier signups enabled" : "Free tier signups restricted"
              );
            }}
            className={`press relative h-6 w-11 rounded-full transition-colors shadow-inner cursor-pointer ${
              freeTierSignup ? "bg-accent" : "bg-border/80"
            }`}
          >
            <span
              aria-hidden
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-bg shadow-sm transition-transform ${
                freeTierSignup ? "translate-x-[22px]" : "translate-x-0.5"
              }`}
            />
          </button>
        </section>

        {/* Hardware Capacity Reserve */}
        <section
          aria-label="Capacity buffer"
          className="rounded-xl border border-border/80 bg-[linear-gradient(145deg,var(--surface)_0%,var(--bg)_100%)] p-6 shadow-sm"
        >
          <div className="border-b border-border/50 pb-4 mb-4">
            <h2 className="font-bold text-text text-base">Cluster RAM Safety Headroom</h2>
            <p className="max-w-2xl text-xs text-text-muted leading-relaxed mt-1">
              Reserve buffer of node physical memory that scheduler will never allocate to customer workloads. Protects
              kernel and node agent processes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <div className="w-48">
              <input
                type="number"
                min={5}
                max={30}
                value={reservePct}
                onChange={(e) => setReservePct(Number(e.target.value))}
                className={inputCls}
              />
            </div>
            <span className="font-mono text-xs text-text-muted">% of total host RAM</span>
            <button
              type="button"
              onClick={() =>
                void savePatch(
                  { capacityReservePct: reservePct, capacity_reserve_pct: reservePct },
                  `RAM safety buffer set to ${reservePct}%`
                )
              }
              className={btnPrimary}
            >
              Update Buffer
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
