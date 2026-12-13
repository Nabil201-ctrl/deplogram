"use client"

import { useState } from "react"
import { Icon } from "@/components/shared/icon"
import { buttonVariants } from "@/components/ui/button"
import styles from "./product-labs.module.css"

const shapes = ["Square", "Rounded", "Circle"]
const radii = ["0", "20%", "50%"]
const colors = ["#ff5c35", "#ad82ff", "#23b69b"]

export function CodeExample() {
  const [shape, setShape] = useState(1)
  const [color, setColor] = useState(0)
  const [copyLabel, setCopyLabel] = useState("Copy CSS")
  const code = `.tile {\n  width: 96px;\n  height: 96px;\n  background: ${colors[color]};\n  border-radius: ${radii[shape]};\n}`
  return (
    <div className={styles.lab}>
      <div className={styles.controls}>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Shape">
          {shapes.map((name, i) => (
            <button key={name} type="button" aria-pressed={shape === i}
              className={buttonVariants({ variant: shape === i ? "secondary" : "ghost", size: "sm", className: "px-3" })}
              onClick={() => { setShape(i); setCopyLabel("Copy CSS") }}>{name}</button>
          ))}
        </div>
        <div className="flex gap-1" role="group" aria-label="Fill color">
          {colors.map((value, i) => (
            <button key={value} type="button" aria-pressed={i === color} aria-label={["Orange", "Purple", "Green"][i]}
              className="grid size-9 cursor-pointer place-items-center rounded-full border border-transparent aria-pressed:border-foreground"
              onClick={() => { setColor(i); setCopyLabel("Copy CSS") }}>
              <span className="size-5 rounded-full" style={{ background: value }} />
            </button>
          ))}
        </div>
      </div>
      <div className={styles.preview}>
        <div className="min-w-0 p-6">
          <pre className="overflow-auto text-sm leading-7"><code id="css-sample">{code}</code></pre>
          <button type="button" className="mt-4 inline-flex min-h-10 items-center gap-2 text-sm hover:text-brand-ink"
            onClick={async () => {
              try { await navigator.clipboard.writeText(code); setCopyLabel("Copied") }
              catch {
                const sample = document.getElementById("css-sample")
                if (sample) window.getSelection()?.selectAllChildren(sample)
                setCopyLabel("Copy the selected CSS manually")
              }
            }}>
            <Icon name="copy" /><span aria-live="polite">{copyLabel}</span>
          </button>
        </div>
        <div className={styles.canvas}>
          <div className="size-24 motion-safe:transition-all motion-safe:duration-500" style={{ borderRadius: radii[shape], background: colors[color] }} />
        </div>
      </div>
    </div>
  )
}

export function StorageEstimate() {
  const [files, setFiles] = useState(500)
  const [size, setSize] = useState(2)
  const total = files * size
  const volume = total >= 1000 ? (total / 1000).toLocaleString("en-US", { maximumFractionDigits: 3 }) + " GB" : total + " MB"
  return (
    <div className={styles.preview}>
      <div className="grid content-center gap-7 p-6 sm:p-10">
        <label>Files <strong>{files}</strong>
          <input type="range" min="1" max="5000" value={files} onChange={e => setFiles(e.currentTarget.valueAsNumber)} />
        </label>
        <label>Average file size <strong>{size} MB</strong>
          <input type="range" min="1" max="20" value={size} onChange={e => setSize(e.currentTarget.valueAsNumber)} />
        </label>
        <p className="text-xs text-muted-foreground">Estimate only. 1 GB = 1,000 MB.</p>
      </div>
      <div className={styles.canvas}>
        <div>
          <div className={styles.blocks} aria-hidden="true">
            {Array.from({ length: 100 }, (_, i) => <span key={i} style={{ opacity: i < Math.ceil(total / 1000) ? 1 : .12 }} />)}
          </div>
          <output className="mt-5 block text-center font-heading text-3xl tracking-tight" aria-label="Estimated storage">{volume}</output>
        </div>
      </div>
    </div>
  )
}
