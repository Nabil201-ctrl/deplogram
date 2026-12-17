"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { formatBytes, formatRelativeTime } from "@/lib/format"
import {
  useClearRequests,
  useReplay,
  useRotateEndpoint,
  useSendSample,
  useWebhookEndpoint,
  useWebhookRequests,
  webhookSamples,
  type WebhookRequest,
} from "@/features/utilities/webhooks"
import { CodeEditor } from "@/components/code-editor/code-editor"
import { notify, useConfirm } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { StatusDot } from "@/components/shared/status-dot"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/app-shell/empty-state"
import { CopyButton, Pane } from "@/features/utilities/components/utility-shell"

const METHOD_TONE: Record<string, string> = {
  GET: "text-success",
  POST: "text-brand-ink",
  PUT: "text-chart-2",
  PATCH: "text-chart-2",
  DELETE: "text-destructive",
}

function buildCurlCommand(request: WebhookRequest, baseUrl?: string): string {
  const url = `${baseUrl || "https://example.com"}${request.path}`
  const parts = [`curl -X ${request.method} '${url.replace(/'/g, "'\\''")}'`]
  for (const [name, value] of request.headers) {
    if (["host", "content-length"].includes(name.toLowerCase())) continue
    parts.push(`  -H '${name}: ${value.replace(/'/g, "'\\''")}'`)
  }
  if (request.body) {
    parts.push(`  -d '${request.body.replace(/'/g, "'\\''")}'`)
  }
  return parts.join(" \\\n")
}

/**
 * A URL that catches whatever is sent to it: requests stream into the list, can be filtered by
 * method or keyword, inspected (Body, Headers, Query), copied as cURL, and replayed at any URL.
 */
export function WebhookTester() {
  const endpoint = useWebhookEndpoint()
  const requests = useWebhookRequests()
  const rotate = useRotateEndpoint()
  const clear = useClearRequests()
  const sendSample = useSendSample()
  const confirm = useConfirm()
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [query, setQuery] = React.useState("")
  const [methodFilter, setMethodFilter] = React.useState<string>("ALL")

  const allItems = requests.data?.items ?? []
  const items = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return allItems.filter((item) => {
      if (methodFilter !== "ALL" && item.method !== methodFilter) return false
      if (q) {
        const hay = `${item.method} ${item.path} ${sourceOf(item)} ${item.body}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [allItems, methodFilter, query])

  const selected = items.find((r) => r.id === selectedId) ?? items[0] ?? null

  const pickedByHand = React.useRef(false)
  React.useEffect(() => {
    if (!pickedByHand.current && items[0]) setSelectedId(items[0].id)
  }, [items])

  const methods = React.useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of allItems) counts.set(r.method, (counts.get(r.method) ?? 0) + 1)
    return ["ALL", ...counts.keys()]
  }, [allItems])

  return (
    <div className="grid gap-4">
      {/* Capture endpoint panel */}
      <section className="workspace-grid grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border border-border/75 bg-card p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <StatusDot tone={endpoint.data ? "success" : "muted"} size="sm" /> {endpoint.data ? "Listening" : "Endpoint"}
            </h2>
            <span className="text-sm text-muted-foreground">Requests to this URL appear in your inbox.</span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            loading={rotate.isPending}
            onClick={() =>
              void confirm({
                title: "Get a new URL?",
                description: "The current URL stops working straight away and its requests are cleared. Update anything that sends to it.",
                confirmLabel: "Get a new URL",
                action: async () => {
                  await rotate.mutateAsync()
                  notify.success("New URL ready")
                },
              })
            }
          >
            <Icon name="refresh" /> Rotate URL
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="surface-sunken flex h-10 min-w-0 flex-[1_1_18rem] items-center gap-2.5 rounded-xl border border-input px-4">
            <Icon name="webhook" size="xs" className="shrink-0 text-muted-foreground" />
            {endpoint.data ? <span className="truncate font-mono text-sm">{endpoint.data.url}</span> : <Skeleton className="h-4 w-72" />}
          </div>
          <CopyButton value={endpoint.data?.url ?? ""} label="Copy URL" />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button loading={sendSample.isPending} />}>
              {!sendSample.isPending && <Icon name="play" />} Send test
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Send a sample to your URL</DropdownMenuLabel>
                {webhookSamples.map((s) => (
                  <DropdownMenuItem
                    key={s.id}
                    onClick={() =>
                      sendSample.mutate(s.id, {
                        onSuccess: (request) => {
                          pickedByHand.current = false
                          setSelectedId(request.id)
                        },
                        onError: (error) => notify.error(error, { title: "Couldn't send the sample" }),
                      })
                    }
                  >
                    <Icon name="webhook" /> {s.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <p className="truncate font-mono text-xs text-muted-foreground">
          <span className="text-foreground/85">curl -X POST {endpoint.data?.url ?? "…"} -d &apos;{`{"hello":"world"}`}&apos;</span>
        </p>
      </section>

      {/* Request inbox & inspector */}
      {requests.isPending ? (
        <div className="grid gap-3 lg:grid-cols-[minmax(16rem,0.85fr)_minmax(0,1.65fr)]">
          <Skeleton className="h-80 rounded-2xl" />
          <Skeleton className="h-80 rounded-2xl" />
        </div>
      ) : allItems.length === 0 ? (
        <EmptyState icon="webhook" title="Nothing received yet." description="Point a service at the URL above, or send a test request to see what arrives." />
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(16rem,0.85fr)_minmax(0,1.65fr)]">
          <Pane
            title={`${items.length} ${items.length === 1 ? "request" : "requests"}`}
            icon="list"
            actions={
              <Button variant="ghost" size="xs" onClick={() => clear.mutate()} disabled={clear.isPending}>
                Clear
              </Button>
            }
          >
            <div className="grid gap-2 border-b border-border/60 p-3">
              <label className="surface-sunken flex h-8 items-center gap-2 rounded-full border border-input px-3">
                <Icon name="search" size="xs" className="shrink-0 text-muted-foreground" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && setQuery("")}
                  placeholder="Filter requests…"
                  aria-label="Filter webhook requests"
                  className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                />
                {query && (
                  <button type="button" aria-label="Clear filter" onClick={() => setQuery("")} className="text-muted-foreground hover:text-foreground">
                    <Icon name="x" size="xs" />
                  </button>
                )}
              </label>
              {methods.length > 2 && (
                <div className="flex flex-wrap gap-1">
                  {methods.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethodFilter(m)}
                      className={cn(
                        "rounded-full px-2.5 py-0.5 font-mono text-[0.6875rem] transition-colors",
                        methodFilter === m ? "bg-brand/15 font-medium text-brand-ink" : "surface-sunken text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <ul className="max-h-[30rem] divide-y divide-border/50 overflow-y-auto">
              {items.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => {
                      pickedByHand.current = true
                      setSelectedId(r.id)
                    }}
                    aria-pressed={selected?.id === r.id}
                    className={cn(
                      "relative grid w-full gap-0.5 px-3.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
                      selected?.id === r.id ? "bg-muted" : "hover:bg-muted/50"
                    )}
                  >
                    {selected?.id === r.id && <span aria-hidden className="metal-brand absolute inset-y-1.5 left-0 w-[3px] rounded-full" />}
                    <span className="flex items-center gap-2 font-mono text-sm">
                      <span className={cn("font-medium", METHOD_TONE[r.method] ?? "text-foreground")}>{r.method}</span>
                      <span className="truncate">{r.path}</span>
                      <span className="ml-auto shrink-0 font-sans text-xs text-muted-foreground">{formatRelativeTime(r.receivedAt)}</span>
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {sourceOf(r)} · {formatBytes(r.size)}
                    </span>
                  </button>
                </li>
              ))}
              {items.length === 0 && (
                <li className="px-4 py-8 text-center text-xs text-muted-foreground">No requests match this filter.</li>
              )}
            </ul>
          </Pane>
          {selected && <RequestDetail key={selected.id} request={selected} endpointUrl={endpoint.data?.url} />}
        </div>
      )}
    </div>
  )
}

function sourceOf(request: WebhookRequest) {
  const agent = request.headers.find(([name]) => name === "user-agent")?.[1] ?? ""
  if (agent.startsWith("GitHub")) return "GitHub"
  if (agent.startsWith("Paystack")) return "Paystack"
  if (agent.includes("curl")) return "curl"
  return request.contentType ?? "unknown type"
}

function RequestDetail({ request, endpointUrl }: { request: WebhookRequest; endpointUrl?: string }) {
  const [tab, setTab] = React.useState<"body" | "headers" | "query">("body")
  const [kvFilter, setKvFilter] = React.useState("")
  const replay = useReplay()
  const [target, setTarget] = React.useState("https://")
  const [outcome, setOutcome] = React.useState<{ status: number | null; durationMs: number; error: string | null } | null>(null)
  const isJson = request.contentType?.includes("json")
  const pretty = React.useMemo(() => {
    if (!isJson) return request.body
    try {
      return JSON.stringify(JSON.parse(request.body), null, 2)
    } catch {
      return request.body
    }
  }, [request.body, isJson])

  const pairs = React.useMemo(() => {
    const raw = tab === "headers" ? request.headers : request.query
    const q = kvFilter.trim().toLowerCase()
    if (!q) return raw
    return raw.filter(([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q))
  }, [kvFilter, request.headers, request.query, tab])

  return (
    <div className="grid min-w-0 gap-3">
      <Pane
        title={
          <span className="flex items-center gap-2 font-mono">
            <span className={cn(METHOD_TONE[request.method])}>{request.method}</span> {request.path}
          </span>
        }
        actions={
          <div className="flex items-center gap-1.5">
            <CopyButton value={buildCurlCommand(request, endpointUrl)} label="Copy cURL" />
            <CopyButton value={pretty || request.body} label="Copy body" />
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2">
          <Segmented
            label="Part"
            className="max-w-full overflow-x-auto [&>button]:px-2"
            size="sm"
            value={tab}
            onChange={(next) => {
              setTab(next)
              setKvFilter("")
            }}
            options={[
              { value: "body", label: "Body" },
              { value: "headers", label: "Headers", count: request.headers.length },
              { value: "query", label: "Query", count: request.query.length },
            ]}
          />
          <span className="font-mono text-xs text-muted-foreground">
            {request.ip} · {formatBytes(request.size)} · {new Date(request.receivedAt).toLocaleTimeString("en-GB")}
          </span>
        </div>
        {tab === "body" ? (
          request.body ? (
            <div className="h-56 md:h-80">
              <CodeEditor modelPath={`webhooks/${request.id}`} filePath={isJson ? "body.json" : "body.txt"} value={pretty} onChange={() => {}} readOnly minimal />
            </div>
          ) : (
            <p className="px-3.5 py-6 text-sm text-muted-foreground">No body.</p>
          )
        ) : (
          <div className="grid">
            {(tab === "headers" ? request.headers : request.query).length > 5 && (
              <div className="border-b border-border/50 px-3.5 py-2">
                <input
                  value={kvFilter}
                  onChange={(e) => setKvFilter(e.target.value)}
                  placeholder={`Filter ${tab}…`}
                  aria-label={`Filter ${tab}`}
                  className="surface-sunken h-8 w-full rounded-full border border-input px-3 text-xs outline-none placeholder:text-muted-foreground sm:w-64"
                />
              </div>
            )}
            <dl className="divide-y divide-border/50">
              {pairs.map(([name, value]) => (
                <div key={name} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-3 [overflow-wrap:anywhere] px-3.5 py-2 font-mono text-[0.8125rem]">
                  <dt className="truncate text-muted-foreground">{name}</dt>
                  <dd className="break-all">{value}</dd>
                </div>
              ))}
              {pairs.length === 0 && <p className="px-3.5 py-6 text-sm text-muted-foreground">None.</p>}
            </dl>
          </div>
        )}
      </Pane>

      <Pane title="Replay" icon="refresh">
        <form
          className="grid gap-2.5 p-4"
          onSubmit={(e) => {
            e.preventDefault()
            setOutcome(null)
            replay.mutate(
              { id: request.id, url: target.trim() },
              { onSuccess: setOutcome, onError: (error) => notify.error(error, { title: "Couldn't replay" }) }
            )
          }}
        >
          <div className="flex gap-2">
            <Input value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Send it to" placeholder="https://your-app.dpl.app/webhooks" className="font-mono" />
            <Button type="submit" variant="outline" loading={replay.isPending} disabled={target.trim().length < 10}>
              Replay
            </Button>
          </div>
          {outcome &&
            (outcome.error ? (
              <p className="flex items-center gap-1.5 text-sm text-destructive">
                <Icon name="circle-x" size="xs" /> {outcome.error}
              </p>
            ) : (
              <p className={cn("flex items-center gap-1.5 text-sm", outcome.status && outcome.status < 400 ? "text-success" : "text-destructive")}>
                <Icon name={outcome.status && outcome.status < 400 ? "check" : "circle-x"} size="xs" />
                Your server answered <span className="font-mono">{outcome.status}</span> in {outcome.durationMs} ms.
              </p>
            ))}
          <p className="text-xs text-muted-foreground">Sends the same method, headers and body again — useful after fixing a handler.</p>
        </form>
      </Pane>
    </div>
  )
}
