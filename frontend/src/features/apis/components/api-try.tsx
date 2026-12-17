"use client"

import * as React from "react"
import { z } from "zod"

import { useViewer } from "@/features/auth/session"
import type { TryRequest } from "@/features/apis/apis"
import { ApiWorkbench, TryField } from "@/features/apis/components/api-workbench"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

type EndpointMode = "send" | "batch"
type BodyFormat = "text" | "html" | "template"

function validMailbox(value: string) {
  const address = value.trim()
  const named = address.match(/^[^<>\r\n]*<([^<>]+)>$/)
  return z.regexes.html5Email.test(named?.[1] ?? address)
}

// ── Email ───────────────────────────────────────────────────────────────────────

export function EmailTry() {
  const viewer = useViewer()
  const own = viewer.data?.email ?? ""
  const [endpoint, setEndpoint] = React.useState<EndpointMode>("send")
  const [format, setFormat] = React.useState<BodyFormat>("text")

  const [from, setFrom] = React.useState("Orders <orders@mail.dpl.app>")
  const [to, setTo] = React.useState<string | null>(null)
  const [batchRecipients, setBatchRecipients] = React.useState<string | null>(null)
  const [subject, setSubject] = React.useState("Your order #1042 is confirmed")
  const [text, setText] = React.useState("Hi Ada,\n\nThanks for your order. We'll email you again when it ships.\n\n— The Orders team")
  const [html, setHtml] = React.useState("<h2>Order #1042 confirmed</h2>\n<p>Thanks for your order. We&apos;ll email you again when it ships.</p>")
  const [template, setTemplate] = React.useState("order-confirmation")
  const [templateDataText, setTemplateDataText] = React.useState('{\n  "order": 1042,\n  "customer": "Ada"\n}')

  const recipient = to ?? own
  const batchList = React.useMemo(() => {
    const raw = batchRecipients ?? (own ? `${own}, team@example.com` : "ada@example.com, team@example.com")
    return raw
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  }, [batchRecipients, own])

  const parsedTemplateData = React.useMemo(() => {
    try {
      const parsed = JSON.parse(templateDataText)
      return parsed && !Array.isArray(parsed) && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
    } catch {
      return null
    }
  }, [templateDataText])

  const request: TryRequest = React.useMemo(() => {
    if (endpoint === "batch") {
      return {
        method: "POST",
        path: "/v1/email/batch",
        body: {
          from,
          messages: batchList.map((address) => ({ to: address, subject, text })),
        },
      }
    }
    if (format === "html") {
      return { method: "POST", path: "/v1/email/send", body: { from, to: recipient, subject, html } }
    }
    if (format === "template") {
      return {
        method: "POST",
        path: "/v1/email/send",
        body: { from, to: recipient, template: template.trim(), data: parsedTemplateData ?? {} },
      }
    }
    return { method: "POST", path: "/v1/email/send", body: { from, to: recipient, subject, text } }
  }, [endpoint, format, from, recipient, batchList, subject, text, html, template, parsedTemplateData])

  const batchError = batchList.length > 100
    ? "A batch can contain up to 100 recipients."
    : batchList.some((address) => !validMailbox(address))
      ? "Check the email addresses in this batch."
      : null
  const validRecipients = endpoint === "batch" ? batchList.length > 0 && !batchError : validMailbox(recipient)
  const validContent = endpoint === "send" && format === "template"
    ? template.trim().length > 0 && parsedTemplateData != null
    : subject.trim().length > 0 && (endpoint === "send" && format === "html" ? html : text).trim().length > 0

  return (
    <ApiWorkbench
      api="email"
      request={request}
      canSend={validMailbox(from) && validRecipients && validContent}
      note="Sends this draft to the workspace test endpoint. Email testing may be unavailable."
      tabs={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented
            label="Email endpoint"
            size="sm"
            value={endpoint}
            onChange={setEndpoint}
            options={[
              { value: "send", label: "Single email" },
              { value: "batch", label: "Batch send" },
            ]}
          />
          {endpoint === "send" && (
            <Segmented
              label="Body format"
              size="sm"
              value={format}
              onChange={setFormat}
              options={[
                { value: "text", label: "Text" },
                { value: "html", label: "HTML" },
                { value: "template", label: "Template" },
              ]}
            />
          )}
        </div>
      }
      preview={
        <div className="workspace-grid grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 p-4">
          <div className="surface-raised min-w-0 overflow-hidden rounded-xl text-sm [overflow-wrap:anywhere]">
            <div className="grid gap-1.5 border-b border-border/70 p-4">
              <p className="text-base font-semibold tracking-tight">
                {endpoint === "send" && format === "template" ? template || "Untitled template" : subject || "No subject"}
              </p>
              <p className="text-xs text-muted-foreground">From {from || "—"}</p>
              <p className="text-xs text-muted-foreground">
                To {endpoint === "batch" ? `${batchList.length} ${batchList.length === 1 ? "recipient" : "recipients"}` : recipient || "—"}
              </p>
            </div>
            {endpoint === "send" && format === "html" ? (
              <iframe
                title="Email HTML preview"
                srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>body{font:14px/1.6 system-ui;margin:16px;overflow-wrap:anywhere}</style><body inert>${html}`}
                sandbox=""
                referrerPolicy="no-referrer"
                className="block h-64 w-full bg-white"
              />
            ) : (
              <p className="max-h-72 min-h-44 overflow-y-auto p-4 leading-relaxed whitespace-pre-wrap">
                {endpoint === "send" && format === "template" ? templateDataText : text}
              </p>
            )}
          </div>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <Icon name="eye" size="xs" />
            {endpoint === "send" && format === "template" ? "Template variables only" : "Local preview · Updates as you type"}
          </span>
        </div>
      }
    >
      <TryField label="From" htmlFor="email-from" hint={from && !validMailbox(from) && <span className="text-destructive">Enter a valid sender address.</span>}>
        <Input id="email-from" value={from} onChange={(e) => setFrom(e.target.value)} className="font-mono" spellCheck={false} />
      </TryField>

      {endpoint === "batch" ? (
        <TryField
          label="Recipients"
          htmlFor="email-batch"
          hint={batchError
            ? <span role="alert" className="text-destructive">{batchError}</span>
            : `${batchList.length} of 100 recipients. Separate addresses with commas or new lines.`}
        >
          <Textarea
            id="email-batch"
            value={batchRecipients ?? (own ? `${own}, team@example.com` : "ada@example.com, team@example.com")}
            onChange={(e) => setBatchRecipients(e.target.value)}
            rows={2}
            className="resize-none font-mono text-xs"
            spellCheck={false}
          />
        </TryField>
      ) : (
        <TryField label="To" htmlFor="email-to" hint={recipient && !validRecipients && <span className="text-destructive">Enter a valid recipient address.</span>}>
          <Input id="email-to" value={recipient} onChange={(e) => setTo(e.target.value)} className="font-mono" inputMode="email" spellCheck={false} />
        </TryField>
      )}

      {(endpoint === "batch" || format !== "template") && (
        <TryField label="Subject" htmlFor="email-subject">
          <Input id="email-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
        </TryField>
      )}

      {endpoint === "send" && format === "template" ? (
        <>
          <TryField label="Template" htmlFor="email-template">
            <Input id="email-template" value={template} onChange={(e) => setTemplate(e.target.value)} className="font-mono" spellCheck={false} />
          </TryField>
          <TryField
            label="Variables"
            htmlFor="email-template-data"
            hint={parsedTemplateData == null ? <span className="text-destructive">Enter a JSON object.</span> : "JSON object passed into your template."}
          >
            <Textarea id="email-template-data" value={templateDataText} onChange={(e) => setTemplateDataText(e.target.value)} rows={4} className="resize-none font-mono text-xs" spellCheck={false} />
          </TryField>
        </>
      ) : endpoint === "send" && format === "html" ? (
        <TryField label="HTML" htmlFor="email-html" hint="Remote images and scripts are blocked in the preview.">
          <Textarea id="email-html" value={html} onChange={(e) => setHtml(e.target.value)} rows={5} className="resize-none font-mono text-xs" spellCheck={false} />
        </TryField>
      ) : (
        <TryField label="Message" htmlFor="email-text">
          <Textarea id="email-text" value={text} onChange={(e) => setText(e.target.value)} rows={4} className="resize-none" />
        </TryField>
      )}
    </ApiWorkbench>
  )
}
