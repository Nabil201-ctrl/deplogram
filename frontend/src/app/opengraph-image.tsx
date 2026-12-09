import { ImageResponse } from "next/og"

import { OgCard } from "@/lib/brand-image"
import { loadHeadingFont } from "@/lib/brand-image"

export const alt = "Deplogram — deploy production apps on one lightweight developer cloud."
export const size = { width: 1200, height: 630 }
export const contentType = "image/png"

export default async function OpenGraphImage() {
  return new ImageResponse(
    <OgCard eyebrow="The lightweight developer cloud · Now Live" title="Deploy production apps. Zero cloud clutter." />,
    {
      ...size,
      fonts: [{ name: "Host Grotesk", data: await loadHeadingFont(), style: "normal", weight: 600 }],
    },
  )
}
