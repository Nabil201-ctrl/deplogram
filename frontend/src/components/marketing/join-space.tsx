"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { useViewer } from "@/features/auth/session"
import { Button, type buttonVariants } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import type { VariantProps } from "class-variance-authority"

type JoinSpaceProps = {
  className?: string
  label?: string
  variant?: VariantProps<typeof buttonVariants>["variant"]
  size?: VariantProps<typeof buttonVariants>["size"]
}

/**
 * Primary launch CTA. Routes signed-in users straight to /dashboard and new visitors to /signup.
 */
export function JoinSpace({ className, label = "Start deploying", variant = "default", size = "sm" }: JoinSpaceProps) {
  const router = useRouter()
  const viewer = useViewer()

  function handleClick() {
    if (viewer.data) {
      router.push("/dashboard")
    } else {
      router.push("/signup")
    }
  }

  return (
    <Button onClick={handleClick} variant={variant} size={size} className={className}>
      {viewer.data ? "Open dashboard" : label}
      <Icon
        name="arrow-up-right"
        className="transition-transform duration-300 ease-out-expo group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
      />
    </Button>
  )
}
