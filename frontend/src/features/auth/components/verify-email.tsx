"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { useSendOtp, useVerifyOtp, useViewer } from "@/features/auth/session"
import { notify } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { Logo } from "@/components/shared/logo"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

/**
 * Verify the 6-digit code sent to the user's email after sign-up.
 * On success, redirects to the dashboard.
 */
export function VerifyEmail() {
  const router = useRouter()
  const { data: viewer } = useViewer()
  const email = viewer?.email ?? ""
  const sendOtp = useSendOtp()
  const verifyOtp = useVerifyOtp()

  const [code, setCode] = React.useState("")
  const [fieldError, setFieldError] = React.useState<string | null>(null)

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setFieldError(null)

    if (!email) {
      return setFieldError("No email address found. Please sign up again to receive a new code.")
    }

    if (!/^\d{6}$/.test(code)) {
      return setFieldError("Please enter the 6-digit verification code.")
    }

    verifyOtp.mutate(
      code,
      {
        onSuccess: ({ valid }) => {
          if (valid) router.replace("/dashboard")
          else setFieldError("This verification code is invalid or expired.")
        },
        onError: (caught) => notify.error(caught, { title: "Verification failed" }),
      }
    )
  }

  const resend = () => {
    sendOtp.mutate(undefined, {
      onSuccess: () => notify.success("Verification code sent"),
      onError: (caught) => notify.error(caught, { title: "Couldn't resend the code" }),
    })
  }

  return (
    <main className="grid min-h-dvh bg-background lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <section className="flex flex-col px-5 py-5 sm:px-10 sm:py-6">
        <header className="flex items-center justify-between gap-4">
          <Logo />
          <Link href="/" className="text-sm text-muted-foreground transition-colors hover:text-foreground">
            deplogram.com
          </Link>
        </header>

        <div className="mx-auto grid w-full max-w-sm flex-1 content-center gap-8 py-12">
          <div className="grid gap-1.5">
            <h1 className="text-3xl font-medium tracking-tight">Verify your email</h1>
            <p className="text-sm text-muted-foreground">
              Enter the 6-digit code sent to <span className="font-medium">{email || "your account email"}</span>.
            </p>
          </div>

          <form onSubmit={submit} noValidate className="grid gap-4">
            <div className="grid gap-1.5">
              <label htmlFor="verify-code" className="text-sm font-medium">
                Verification code
              </label>
              <Input
                id="verify-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                autoFocus
                required
                placeholder="000000"
                className="h-11 max-w-48 font-mono text-lg tracking-[0.4em]"
              />
            </div>

            {fieldError && (
              <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-destructive/20 bg-destructive/5 px-3.5 py-3 text-[0.8125rem] leading-snug text-destructive">
                <Icon name="circle-alert" size="xs" className="mt-0.5 shrink-0" /> {fieldError}
              </div>
            )}

            <Button type="submit" size="lg" className="mt-1 w-full" loading={verifyOtp.isPending} disabled={code.length !== 6 || !email.trim()}>
              Verify code
            </Button>

            <p className="text-sm text-muted-foreground">
              Didn't receive it?{" "}
              <button type="button" onClick={resend} disabled={!email || sendOtp.isPending} className="text-foreground underline-offset-2 hover:underline">
                Resend code
              </button>
            </p>
          </form>

          <p className="text-sm text-muted-foreground">
            Already have an account?{" "}
            <Link href="/signin" className="text-foreground underline-offset-2 hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </section>
    </main>
  )
}
