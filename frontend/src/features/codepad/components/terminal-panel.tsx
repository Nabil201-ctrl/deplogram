"use client"

import * as React from "react"
import { useQuery } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"
import { cn } from "@/lib/utils"
import { notify } from "@/components/feedback"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import { StatusDot } from "@/components/shared/status-dot"

const startTerminalSchema = z.object({ id: z.string() })
const terminalLogsSchema = z.object({
  lines: z.array(z.object({ n: z.number(), text: z.string() })),
  done: z.boolean().default(false),
  exitCode: z.number().nullable().optional(),
})

function useTerminalLogs(sessionId: string | null) {
  return useQuery({
    queryKey: ["codepad", "terminal", sessionId],
    queryFn: () =>
      apiFetch(`/v1/pads/terminal/${encodeURIComponent(sessionId!)}/logs?after=0`, {
        schema: terminalLogsSchema,
      }),
    enabled: Boolean(sessionId),
    refetchInterval: (query) => (query.state.data?.done ? false : 1500),
  })
}

export function TerminalPanel({ padId }: { padId: string }) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const [sessionId, setSessionId] = React.useState<string | null>(null)
  const [starting, setStarting] = React.useState(false)
  const [command, setCommand] = React.useState("")
  const [sending, setSending] = React.useState(false)

  const { data: logs, isLoading } = useTerminalLogs(sessionId)

  const startSession = React.useCallback(async () => {
    setStarting(true)
    try {
      const { id } = await apiFetch(`/v1/pads/${encodeURIComponent(padId)}/terminal`, {
        method: "POST",
        schema: startTerminalSchema,
      })
      setSessionId(id)
    } catch (caught) {
      notify.error(caught, { title: "Couldn't start terminal" })
    } finally {
      setStarting(false)
    }
  }, [padId])

  const closeSession = React.useCallback(async (id: string) => {
    setSessionId(null)
    try {
      await apiFetch(`/v1/pads/terminal/${encodeURIComponent(id)}`, {
        method: "DELETE",
        schema: z.unknown(),
      })
    } catch {}
  }, [])

  React.useEffect(() => {
    void startSession()
  }, [startSession])

  React.useEffect(() => {
    return () => {
      if (sessionId) {
        void apiFetch(`/v1/pads/terminal/${encodeURIComponent(sessionId)}`, {
          method: "DELETE",
          schema: z.unknown(),
        })
      }
    }
  }, [sessionId])

  React.useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [logs?.lines.length])

  const sendCommand = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!sessionId || !command.trim()) return
    setSending(true)
    try {
      await apiFetch(`/v1/pads/terminal/${encodeURIComponent(sessionId)}/input`, {
        method: "POST",
        json: { input: `${command}\n` },
        schema: z.unknown(),
      })
      setCommand("")
    } catch (caught) {
      notify.error(caught, { title: "Couldn't send input" })
    } finally {
      setSending(false)
    }
  }

  const running = sessionId != null && !logs?.done
  const outcome = logs?.done ? (logs.exitCode === 0 ? "ok" : "failed") : null

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-border/60 px-3 text-xs">
        <span className="font-medium text-muted-foreground">Terminal</span>
        {sessionId && (
          <span className="flex items-center gap-1.5">
            {running ? (
              <span className="flex items-center gap-1.5 text-brand-ink">
                <StatusDot tone="progress" motion="progress" size="sm" /> Running
              </span>
            ) : outcome === "ok" ? (
              <span className="flex items-center gap-1.5 text-success">
                <StatusDot tone="success" size="sm" /> Finished · exit 0
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-destructive">
                <StatusDot tone="danger" size="sm" /> Failed · exit {logs?.exitCode ?? "?"}
              </span>
            )}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            loading={starting}
            onClick={() => (sessionId ? void closeSession(sessionId) : void startSession())}
          >
            <Icon name="terminal" size="xs" />
            {sessionId ? "Close" : "Start"}
          </Button>
        </div>
      </div>

      <div ref={scrollRef} className="surface-sunken min-h-0 flex-1 overflow-y-auto p-3 font-mono text-xs leading-relaxed">
        {sessionId == null ? (
          <p className="text-muted-foreground">{starting ? "Starting terminal…" : "Terminal closed."}</p>
        ) : isLoading ? (
          <p className="text-muted-foreground">Connecting…</p>
        ) : (logs?.lines.length ?? 0) === 0 ? (
          <p className="text-muted-foreground">Ready. Run a command below.</p>
        ) : (
          <pre className="whitespace-pre-wrap break-words text-foreground">
            {logs?.lines.map((line) => line.text).join("")}
            {logs?.done && `\n[session exited with code ${logs.exitCode ?? "unknown"}]`}
          </pre>
        )}
      </div>

      <form onSubmit={sendCommand} className="flex items-center gap-2 border-t border-border/60 px-3 py-2">
        <span className="font-mono text-xs text-muted-foreground">$</span>
        <input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          disabled={!running || sending}
          placeholder={running ? "Type a command and press Enter…" : "Start terminal to run commands"}
          spellCheck={false}
          autoComplete="off"
          className={cn("h-7 min-w-0 flex-1 bg-transparent font-mono text-xs outline-none placeholder:text-muted-foreground/60")}
        />
        <Button type="submit" variant="ghost" size="xs" disabled={!running || !command.trim() || sending}>
          Run
        </Button>
      </form>
    </div>
  )
}
