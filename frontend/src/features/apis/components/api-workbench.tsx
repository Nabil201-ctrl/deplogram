"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import { useTryApi, type ApiId, type TryRequest, type TryResult } from "@/features/apis/apis"
import { EndpointList, MethodTag, ResponsePane, SnippetPane } from "@/features/apis/components/api-parts"
import { errorMessage } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { Segmented } from "@/components/shared/segmented"
import { Pane } from "@/components/shared/pane"
import { Button } from "@/components/ui/button"

/** Keep the editable draft separate from the last server response. */
export function ApiWorkbench({
  api,
  request,
  canSend = true,
  note,
  tabs,
  preview,
  onResult,
  children,
}: {
  api: ApiId
  request: TryRequest
  canSend?: boolean
  note: React.ReactNode
  /** Switch between endpoints when an API offers more than one. */
  tabs?: React.ReactNode
  preview: React.ReactNode
  onResult?: (result: TryResult, request: TryRequest) => void
  /** The fields. */
  children: React.ReactNode
}) {
  const send = useTryApi()
  const [view, setView] = React.useState<"preview" | "code">("preview")
  const [result, setResult] = React.useState<TryResult | null>(null)
  const [failure, setFailure] = React.useState<string | null>(null)

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSend || send.isPending) return
    setResult(null)
    setFailure(null)
    send.mutate(request, {
      onSuccess: (r) => {
        setResult(r)
        onResult?.(r, request)
      },
      onError: (error) => setFailure(errorMessage(error)),
    })
  }

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2">
      <div className="grid min-w-0 gap-3">
        <Pane title="Request" icon="send" actions={<span className="mr-2 rounded-md bg-brand/10 px-2 py-1 text-xs font-medium text-brand-ink">Test mode</span>}>
          <form onSubmit={submit} className="@container grid min-w-0 grid-cols-[minmax(0,1fr)]">
            {tabs && <div className="border-b border-border/60 px-4 py-3">{tabs}</div>}
            <p className="surface-sunken mx-4 mt-4 flex items-center gap-3 rounded-lg px-3 py-2.5 text-[0.8125rem]">
              <MethodTag method={request.method} />
              {request.path}
            </p>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 p-4">{children}</div>
            <div className="flex flex-wrap items-center gap-3 border-t border-border/60 px-3.5 py-3">
              <p className="min-w-0 flex-[1_1_11rem] text-xs leading-relaxed text-pretty text-muted-foreground">{note}</p>
              <Button type="submit" loading={send.isPending} disabled={!canSend || send.isPending}>
                {!send.isPending && <Icon name="send" />} Send test
              </Button>
            </div>
            {failure && (
              <p role="alert" className="flex items-center gap-1.5 border-t border-border/60 px-3.5 py-2.5 text-sm text-destructive">
                <Icon name="circle-x" size="xs" /> {failure}
              </p>
            )}
          </form>
        </Pane>
        <ResponsePane result={result} pending={send.isPending} />
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        <Pane
          title="Draft"
          icon="mail"
          actions={
            <Segmented
              label="Draft view"
              size="sm"
              value={view}
              onChange={setView}
              options={[{ value: "preview", label: "Preview" }, { value: "code", label: "Code" }]}
            />
          }
        >
          {view === "preview" ? preview : <SnippetPane request={request} />}
        </Pane>
        <EndpointList api={api} />
      </div>
    </div>
  )
}

/** A label beside its control on wide panes, above it on narrow ones. */
export function TryField({ label, hint, htmlFor, children, className }: { label: string; hint?: React.ReactNode; htmlFor?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 @min-[425px]:grid-cols-[5rem_minmax(0,1fr)] @min-[425px]:items-start @min-[425px]:gap-3", className)}>
      <label htmlFor={htmlFor} className="text-[0.8125rem] font-medium @min-[425px]:pt-2">
        {label}
      </label>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
        {children}
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  )
}
