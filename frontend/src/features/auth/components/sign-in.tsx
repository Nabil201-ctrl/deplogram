"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"

import { signInRefusal, useSignIn, useViewer } from "@/features/auth/session"
import { API_URL } from "@/lib/api-client"
import { notify } from "@/components/feedback"
import { Icon } from "@/components/shared/icon"
import { AuthFrame, GoogleMark } from "./auth-frame"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"

/** Only same-site paths, so ?callbackUrl can't send people elsewhere after signing in. */
function safeNext(value: string | null) {
  return value && value.startsWith("/") && !value.startsWith("//") ? value : "/dashboard"
}

/**
 * Sign in to Your Galley: email and password, then — with two-factor on — a code from the
 * authenticator app (or a recovery code). The form on the left; on wide screens, a deploy in
 * progress on the right, so the page says what's behind it.
 */
export function SignIn() {
  const router = useRouter()
  const next = safeNext(useSearchParams().get("callbackUrl"))
  const viewer = useViewer()
  const signIn = useSignIn()

  const [step, setStep] = React.useState<"password" | "code">("password")
  const [email, setEmail] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [revealed, setRevealed] = React.useState(false)
  const [code, setCode] = React.useState("")
  const [recovery, setRecovery] = React.useState(false)
  const [fieldError, setFieldError] = React.useState<string | null>(null)

  // Already signed in (a bookmarked /signin): go straight on.
  React.useEffect(() => {
    if (viewer.data) router.replace(next)
  }, [viewer.data, next, router])

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setFieldError(null)
    signIn.mutate(
      { email: email.trim(), password, ...(step === "code" && { code: code.trim() }) },
      {
        onSuccess: () => router.replace(next),
        onError: (caught) => {
          const refusal = signInRefusal(caught)
          if (refusal === "two_factor_required") return setStep("code")
          if (refusal === "invalid_code")
            return setFieldError(
              recovery
                ? "This recovery code is invalid or has already been used."
                : "Incorrect verification code. Please enter the latest code from your authenticator app."
            )
          if (refusal === "invalid_credentials")
            return setFieldError("The email or password you entered is incorrect. Please try again or reset your password.")
          notify.error(caught, { title: "Unable to sign in" })
        },
      }
    )
  }

  return (
    <AuthFrame>
      {step === "password" ? (
        <div className="grid gap-1.5">
          <h1 className="text-3xl font-medium tracking-[-0.045em]">Sign in</h1>
          <p className="text-sm text-muted-foreground">Sign in to your Deplogram workspace.</p>
        </div>
      ) : (
        <div className="grid gap-1.5">
          <h1 className="text-3xl font-medium tracking-[-0.045em]">One more step</h1>
          <p className="text-sm text-muted-foreground">
            {recovery ? "Enter one of the recovery codes you saved." : "Enter the 6-digit code from your authenticator app."}
          </p>
        </div>
      )}

      {step === "password" && (
        <div className="grid gap-3">
          <Button
            type="button"
            variant="outline"
            className="w-full justify-center"
            onClick={() => {
              window.location.href = `${API_URL}/v1/auth/google/sign-in`;
            }}
            disabled={signIn.isPending}
          >
            <GoogleMark />
            Continue with Google
          </Button>
          <span className="relative flex items-center">
            <span className="flex-1 border-b border-border/60" />
            <span className="px-2 text-xs text-muted-foreground">or continue with email</span>
            <span className="flex-1 border-b border-border/60" />
          </span>
        </div>
      )}

      <form onSubmit={submit} noValidate className="grid gap-4">
        {step === "password" ? (
          <>
            <div className="grid gap-1.5">
              <label htmlFor="signin-email" className="text-sm font-medium">
                Email
              </label>
              <Input
                id="signin-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                autoFocus
                required
                placeholder="you@company.com"
                className="h-10"
              />
            </div>
            <div className="grid gap-1.5">
              <div className="flex items-baseline justify-between">
                <label htmlFor="signin-password" className="text-sm font-medium">
                  Password
                </label>
                <Link href="/contact?topic=account" className="text-xs text-muted-foreground transition-colors hover:text-foreground">
                  Forgot it?
                </Link>
              </div>
              <InputGroup className="h-10">
                <InputGroupInput
                  id="signin-password"
                  type={revealed ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" aria-label={revealed ? "Hide password" : "Show password"} aria-pressed={revealed} onClick={() => setRevealed((r) => !r)}>
                    <Icon name={revealed ? "eye-off" : "eye"} />
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </div>
          </>
        ) : (
          <div className="grid gap-1.5">
            <label htmlFor="signin-code" className="text-sm font-medium">
              {recovery ? "Recovery code" : "Code"}
            </label>
            <Input
              key={recovery ? "recovery" : "totp"}
              id="signin-code"
              value={code}
              onChange={(e) => setCode(recovery ? e.target.value : e.target.value.replace(/\D/g, "").slice(0, 6))}
              autoComplete="one-time-code"
              inputMode={recovery ? "text" : "numeric"}
              autoFocus
              placeholder={recovery ? "xxxxx-xxxx" : "000000"}
              className={recovery ? "h-10 font-mono" : "h-14 w-full rounded-xl text-center text-2xl tracking-[0.48em] tabular-nums"}
            />
            <button
              type="button"
              onClick={() => {
                setRecovery((r) => !r)
                setCode("")
                setFieldError(null)
              }}
              className="w-fit text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              {recovery ? "Use your authenticator app" : "Lost your phone? Use a recovery code"}
            </button>
          </div>
        )}

        {fieldError && (
          <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-destructive/20 bg-destructive/5 px-3.5 py-3 text-[0.8125rem] leading-snug text-destructive">
            <Icon name="circle-alert" size="xs" className="mt-0.5 shrink-0" /> {fieldError}
          </div>
        )}

        <Button
          type="submit"
          size="lg"
          className="mt-1 w-full"
          loading={signIn.isPending}
          disabled={step === "password" ? !email.trim() || !password : recovery ? code.trim().length < 8 : code.length !== 6}
        >
          {step === "password" ? "Sign in" : "Verify"}
        </Button>

        {step === "code" && (
          <button
            type="button"
            onClick={() => {
              setStep("password")
              setCode("")
              setRecovery(false)
              setFieldError(null)
            }}
            className="justify-self-center text-sm text-muted-foreground hover:text-foreground"
          >
            <Icon name="arrow-left" size="xs" className="mr-1 inline" />
            Use a different account
          </button>
        )}
      </form>

      {step === "password" && (
        <p className="text-sm text-muted-foreground">
          No account yet?{" "}
          <Link href="/signup" className="text-foreground underline-offset-2 hover:underline">
            Create one
          </Link>
          .
        </p>
      )}
    </AuthFrame>
  )
}
