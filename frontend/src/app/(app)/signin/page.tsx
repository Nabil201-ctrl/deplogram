import { Suspense } from "react"
import { SignIn } from "@/features/auth/components/sign-in"

export default function SignInPage() {
  return (
    <Suspense fallback={null}>
      <SignIn />
    </Suspense>
  )
}
