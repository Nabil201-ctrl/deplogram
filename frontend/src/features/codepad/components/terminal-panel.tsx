"use client"

import * as React from "react"

import { Terminal } from "xterm"
import { FitAddon } from "@xterm/addon-fit"
import { WebLinksAddon } from "@xterm/addon-web-links"
import "xterm/css/xterm.css"

import { apiFetch } from "@/lib/api-client"
import { z } from "zod"
import { cn } from "@/lib/utils"
import { notify } from "@/components/feedback"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import { StatusDot } from "@/components/shared/status-dot"

const startTerminalSchema = z.object({ id: z.string() })

export function TerminalPanel({ padId }: { padId: string }) {
  const containerRef = React.useRef<HTMLDivElement>(null)
  const terminalRef = React.useRef<Terminal | null>(null)
  const fitAddonRef = React.useRef<FitAddon | null>(null)
  const [sessionId, setSessionId] = React.useState<string | null>(null)
  const inputBufferRef = React.useRef("")
  const lastNRef = React.useRef(0)

  const { data: logs, isLoading } = useTerminalLogs(sessionId)

  // ── Start a terminal session on mount ──────────────────────────────────────
  React.useEffect(() => {
    void apiFetch(`/v1/pads/${padId}/terminal`, {
      method: "POST",
      schema: startTerminalSchema,
    }).then(
      ({ id }) => {
        setSessionId(id)
        notify.success("Terminal started")
      },
      (caught) => {
        notify.error(caught, { title: "Couldn't start terminal" })
      },
    )
    return () => {
      if (sessionId) {
        void apiFetch(`/v1/terminal/${sessionId}`, { method: "DELETE" })
      }
    }
  }, [padId])

  // ── Initialize xterm.js ────────────────────────────────────────────────────
  React.useEffect(() => {
    if (!containerRef.current) return

    const term = new Terminal({
      cursorStyle: "block",
      fontSize: 13,
      fontFamily: '"Menlo", "Monaco", "Courier New", monospace',
      theme: { background: "#0f172a" },
      scrollback: 1000,
    })
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon())
    term.open(containerRef.current!)
    fitAddon.fit()

    terminalRef.current = term
    fitAddonRef.current = fitAddon

    term.onKey((e) => {
      const { key, domEvent } = e
      if (!sessionId) return

      if (domEvent.key === "Enter") {
        term.write("\r\n")
        if (inputBufferRef.current.trim()) {
          void apiFetch(`/v1/terminal/${sessionId}/input`, {
            method: "POST",
            json: { input: inputBufferRef.current + "\n" },
          })
        }
        inputBufferRef.current = ""
        return
      }

      if (domEvent.key === "Backspace") {
        if (inputBufferRef.current.length > 0) {
          inputBufferRef.current = inputBufferRef.current.slice(0, -1)
          term.write("\b \b")
        }
        return
      }

      if (key.length === 1) {
        inputBufferRef.current += key
        term.write(key)
      }
    })

    return () => {
      term.dispose()
      terminalRef.current = null
      fitAddonRef.current = null
    }
  }, [sessionId])

  // ── Write new log lines to the terminal ────────────────────────────────────
  React.useEffect(() => {
    if (!terminalRef.current || !logs) return

    const newLines = logs.lines.filter((l) => l.n > lastNRef.current)
    for (const line of newLines) {
      terminalRef.current.write(line.text)
      lastNRef.current = line.n
    }

    if (logs.done && terminalRef.current) {
      terminalRef.current.write(
        `\r\n\r\n[session exited with code ${logs.exitCode ?? "unknown"}]\r\n`,
      )
    }
  }, [logs])

  // ── Fit terminal on window resize ──────────────────────────────────────────
  React.useEffect(() => {
    if (!fitAddonRef.current) return
    const id = window.setInterval(() => fitAddonRef.current!.fit(), 1000)
    return () => window.clearInterval(id)
  }, [])

  const running = sessionId != null && !logs?.done
  const outcome = logs?.done ? (logs.exitCode === 0 ? "ok" : "failed") : null

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border/60 px-3 text-xs">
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
                <StatusDot tone="danger" size="sm" /> Failed · exit {logs?.exitCode}
              </span>
            )}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => {
              if (sessionId) {
                void apiFetch(`/v1/terminal/${sessionId}`, { method: "DELETE" })
                setSessionId(null)
                inputBufferRef.current = ""
                lastNRef.current = 0
                terminalRef.current?.write("\r\n[session closed]\r\n")
              } else {
                void apiFetch(`/v1/pads/${padId}/terminal`, {
                  method: "POST",
                  schema: startTerminalSchema,
                }).then(
                  ({ id }: { id: string }) => {
                    setSessionId(id)
                    notify.success("Terminal started")
                  },
                  (caught) => {
                    notify.error(caught, { title: "Couldn't start terminal" })
                  },
                )
              }
            }}
          >
            {!sessionId && <Icon name="terminal" />}
            {sessionId ? "Close Terminal" : "Terminal"}
          </Button>
        </div>
      </div>
      <div
        ref={containerRef}
        className="min-h-0 flex-1 bg-[#0f172a] relative"
        style={{ height: "100%" }}
      >
        {sessionId == null && (
          <div className="grid flex-1 place-items-center p-4 text-center text-sm text-muted-foreground">
            Starting terminal…
          </div>
        )}
        {isLoading && (
          <div className="absolute inset-0 bg-black/50 flex items-center justify-center z-10">
            <span className="text-xs text-muted-foreground">Loading…</span>
          </div>
        )}
      </div>
      <p className="border-t border-border/60 bg-muted/40 px-3 py-1.5 text-[0.625rem] text-muted-foreground">
        Type commands and press Enter to run. Use{" "}
        <kbd className="mx-0.5 px-1 py-0.5 rounded border border-border/60 bg-[#0f172a] text-xs">Ctrl+C</kbd>{" "}
        to interrupt.
      </p>
    </div>
  )
}

function isMac() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
}
