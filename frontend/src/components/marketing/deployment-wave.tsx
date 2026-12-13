"use client"

import { useEffect, useRef } from "react"

const glyphs = " .:-=+xX#"

export function DeploymentWave() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx) return

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    let visible = false
    let timer: number | undefined

    function draw() {
      if (!canvas || !ctx) return
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      const t = motion.matches ? 0 : performance.now() / 1000
      ctx.clearRect(0, 0, width, height)
      ctx.fillStyle = getComputedStyle(canvas).color
      ctx.font = "11px monospace"
      ctx.textBaseline = "middle"

      // Two crossing waves build a denser trail where they meet.
      for (let x = 0; x < width; x += 7) {
        const u = x / Math.max(width, 720) * 14
        const a = .5 + .19 * Math.sin(u - t) + .07 * Math.cos(2.4 * u + t)
        const b = .5 + .16 * Math.cos(u * 1.4 + t * .7)
        for (let y = 6; y < height; y += 11) {
          const v = y / height
          const density = .78 * Math.exp(-90 * (v - a) ** 2) + .48 * Math.exp(-65 * (v - b) ** 2)
          const intensity = density * (.85 + .15 * Math.sin(x * 13 + y * 7 + t * 6))
          if (intensity < .1) continue
          ctx.globalAlpha = Math.min(1, .25 + intensity)
          ctx.fillText(glyphs[Math.min(glyphs.length - 1, Math.round(intensity * 8))], x, y)
        }
      }
    }

    function update() {
      window.clearInterval(timer)
      if (!visible || document.hidden) return
      draw()
      if (!motion.matches) timer = window.setInterval(draw, 60)
    }

    const resize = new ResizeObserver(() => {
      const scale = Math.min(window.devicePixelRatio, 2)
      canvas.width = canvas.clientWidth * scale
      canvas.height = canvas.clientHeight * scale
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      update()
    })
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      update()
    })
    resize.observe(canvas)
    observer.observe(canvas)
    motion.addEventListener("change", update)
    document.addEventListener("visibilitychange", update)
    return () => {
      window.clearInterval(timer)
      observer.disconnect()
      resize.disconnect()
      motion.removeEventListener("change", update)
      document.removeEventListener("visibilitychange", update)
    }
  }, [])

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-0 h-[35%] w-full text-brand [mask-image:linear-gradient(90deg,transparent,black_25%,black_80%,transparent)]"
    />
  )
}
