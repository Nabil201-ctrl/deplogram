"use client"

import { useEffect, useRef } from "react"
import { useTheme } from "next-themes"
import { NODE_GRAPH_LAYOUTS, NODE_GRAPH_SPEC } from "@/lib/node-graph"
import styles from "./marketing-design.module.css"

// Stamp a single shaded cube across the surface instead of drawing thousands of paths per frame.
function createCube(color: string) {
  const cube = document.createElement("canvas")
  cube.width = cube.height = 48
  const ctx = cube.getContext("2d")!
  ctx.fillStyle = color
  ctx.fill(new Path2D("M0 12 24 0 48 12 24 24Z"))
  ctx.globalAlpha = .55
  ctx.fill(new Path2D("M0 12 24 24 24 48 0 36Z"))
  ctx.globalAlpha = .24
  ctx.fill(new Path2D("M24 24 48 12 48 36 24 48Z"))
  return cube
}

// Build the navbar mark from three hollow rings, a solid sphere and four rails.
function createLogo() {
  const { nodes, edges, live, viewBox } = NODE_GRAPH_LAYOUTS.mark
  const { nodeRadius, nodeStroke, edgeStroke } = NODE_GRAPH_SPEC.mark
  const outer = nodeRadius + nodeStroke / 2
  const points = []
  const turn = Math.PI * 2

  for (const node of nodes) {
    const solid = node.id === live
    const rows = solid ? 29 : 14
    for (let j = 0; j < rows; j++) {
      const v = solid ? Math.PI * ((j + .5) / rows - .5) : turn * j / rows
      const radius = solid ? outer * Math.cos(v) : nodeRadius + nodeStroke / 2 * Math.cos(v)
      const count = Math.ceil(turn * radius / .4)
      for (let i = 0; i < count; i++) {
        const u = turn * i / count
        points.push({
          x: node.x + radius * Math.cos(u),
          y: node.y + radius * Math.sin(u),
          z: (solid ? outer : nodeStroke / 2) * Math.sin(v),
          light: Math.sin(v),
        })
      }
    }
  }

  for (const [from, to] of edges) {
    const a = nodes.find(n => n.id === from)!
    const b = nodes.find(n => n.id === to)!
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const dx = (b.x - a.x) / length
    const dy = (b.y - a.y) / length
    for (let d = nodeRadius; d < length - nodeRadius; d += .4) {
      for (let i = 0; i < 12; i++) {
        const angle = turn * i / 12
        const offset = edgeStroke / 2 * Math.cos(angle)
        points.push({
          x: a.x + d * dx - offset * dy,
          y: a.y + d * dy + offset * dx,
          z: edgeStroke / 2 * Math.sin(angle),
          light: Math.sin(angle) * .65,
        })
      }
    }
  }

  return points.map(p => ({
    ...p, x: p.x - viewBox[0] / 2, y: p.y - viewBox[1] / 2, depth: 0,
  }))
}

function drawLogo(ctx: CanvasRenderingContext2D, cube: HTMLCanvasElement, points: ReturnType<typeof createLogo>, t: number) {
  const yaw = .36 * Math.sin(t * .38 + .7)
  const pitch = .2 * Math.cos(t * .45)
  const cy = Math.cos(yaw)
  const sy = Math.sin(yaw)
  const cp = Math.cos(pitch)
  const sp = Math.sin(pitch)
  const centerY = 286 + 6 * Math.sin(t * .6)
  const beat = (.5 - .5 * Math.cos(t * Math.PI / 2)) ** 2
  const magnification = 20 * (1 + .045 * beat)

  for (const p of points) p.depth = (p.z * cy - p.x * sy) * cp + p.y * sp
  points.sort((a, b) => a.depth - b.depth)
  for (const p of points) {
    const scale = magnification / (1 - p.depth / 75)
    const x = p.x * cy + p.z * sy
    const y = p.y * cp - (p.z * cy - p.x * sy) * sp
    const shimmer = (.5 + .5 * Math.cos(.25 * (p.x + p.y) - t * .9)) ** 8
    const size = (.34 + .065 * p.light + .055 * shimmer + .04 * beat) * scale
    ctx.globalAlpha = Math.min(1, .59 + .32 * p.light + .18 * shimmer + .14 * beat)
    ctx.drawImage(cube, 540 + x * scale - size / 2, centerY + y * scale - size / 2, size, size)
  }
}

export function VoxelField({ variant = "wave" }: { variant?: "wave" | "logo" }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { resolvedTheme } = useTheme()

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx) return

    const logo = variant === "logo" ? createLogo() : null
    const waveColor = resolvedTheme === "light" ? "#ec5420" : "#fff1db"
    const cube = createCube(logo ? getComputedStyle(canvas).color : waveColor)
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
    let visible = false
    let timer: number | undefined

    const draw = () => {
      const t = reduced.matches ? 0 : performance.now() / 1000
      ctx.clearRect(0, 0, 1080, 540)
      if (logo) return drawLogo(ctx, cube, logo, t)

      for (let row = -16; row <= 16; row++) {
        const fade = Math.cos(row * Math.PI / 34) ** 2
        for (let x = Math.abs(row % 2) * 10; x < 1080; x += 20) {
          const phase = x * .012 + row * .12 - t * .55
          const crest = (.5 + .5 * Math.sin(phase)) ** 3
          const swell = Math.sin(x * .007 - row * .06 + t * .3)
          const y = 300 + row * 10 - 86 * crest + 52 * swell - (x - 540) * .14
          const size = 4 + 7 * crest + 2 * fade
          ctx.globalAlpha = fade * (.18 + .54 * crest)
          ctx.drawImage(cube, x - size / 2, y - size / 2, size, size)
        }
      }
    }

    const update = () => {
      window.clearInterval(timer)
      if (!visible || document.hidden) return
      draw()
      if (!reduced.matches) timer = window.setInterval(draw, 40)
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      update()
    })
    const resize = new ResizeObserver(() => {
      const scale = Math.min(canvas.clientWidth * window.devicePixelRatio / 1080, 2)
      canvas.width = Math.round(1080 * scale)
      canvas.height = Math.round(540 * scale)
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      update()
    })
    observer.observe(canvas)
    resize.observe(canvas)
    reduced.addEventListener("change", update)
    document.addEventListener("visibilitychange", update)
    return () => {
      window.clearInterval(timer)
      observer.disconnect()
      resize.disconnect()
      reduced.removeEventListener("change", update)
      document.removeEventListener("visibilitychange", update)
    }
  }, [resolvedTheme, variant])

  return <canvas ref={ref} aria-hidden="true" width="1080" height="540" className={variant === "logo" ? styles.voxelField + " " + styles.voxelLogo : styles.voxelField} />
}
