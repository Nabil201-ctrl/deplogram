"use client"

import * as React from "react"
import { useTheme } from "next-themes"

import { cn } from "@/lib/utils"
import { ShaderBackground, shaderPalettes } from "@/components/ui/shader-background"

type EmberShaderProps = {
  className?: string
  /** Animation speed multiplier. */
  speed?: number
  /** Adds smooth edge fades into bg-background so the silk wake melts cleanly into the dark canvas. */
  fade?: "both" | "bottom" | "none"
}

/**
 * Theme-aware wrapper around the WebGL Silk ShaderBackground using Deplogram's deep ember palette.
 */
export function EmberShader({ className, speed = 0.9, fade = "both" }: EmberShaderProps) {
  const { resolvedTheme } = useTheme()
  const [mounted, setMounted] = React.useState(false)
  React.useEffect(() => setMounted(true), [])

  const isLight = mounted && resolvedTheme === "light"
  const colors = isLight ? shaderPalettes.emberLight : shaderPalettes.emberDark

  return (
    <div aria-hidden className={cn("pointer-events-none relative overflow-hidden", className)}>
      <ShaderBackground colors={colors} speed={speed} className="h-full w-full" />
      {(fade === "both" || fade === "bottom") && (
        <div className="absolute inset-x-0 bottom-0 h-44 bg-linear-to-t from-background via-background/80 to-transparent" />
      )}
      {fade === "both" && (
        <div className="absolute inset-x-0 top-0 h-36 bg-linear-to-b from-background via-background/75 to-transparent" />
      )}
    </div>
  )
}

/**
 * Overlapping diagonal silk wake ribbon that flows organically behind section transitions,
 * creating the layered depth of the 21st.dev layout without boxed dividers.
 */
export function ShaderDivider({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn("pointer-events-none relative -my-16 h-48 w-full overflow-hidden sm:-my-20 sm:h-64", className)}
    >
      <EmberShader speed={0.62} fade="both" className="absolute inset-0 opacity-85" />
    </div>
  )
}
