import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const containerVariants = cva("mx-auto w-full px-(--site-gutter)", {
  variants: {
    size: {
      default: "max-w-(--site-width)",
      narrow: "max-w-3xl",
    },
  },
  defaultVariants: { size: "default" },
})

type ContainerProps = React.ComponentProps<"div"> & VariantProps<typeof containerVariants>

/** Shared page width and responsive gutters. */
export function Container({ className, size, ...props }: ContainerProps) {
  return <div className={cn(containerVariants({ size }), className)} {...props} />
}
