import { redirect } from "next/navigation"

/** Waitlist is closed — Deplogram is officially live. Send visitors straight to sign up. */
export default function WaitlistRedirectPage() {
  redirect("/signup")
}
