"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import { AnimatePresence, motion, useMotionValueEvent, useScroll } from "motion/react"
import { useLenis } from "lenis/react"

import { cn } from "@/lib/utils"
import { entrance } from "@/lib/motion"
import { buttonVariants } from "@/components/ui/button"
import { Icon } from "@/components/shared/icon"
import { JoinSpace } from "@/components/marketing/join-space"

const SHOW_AFTER_PX = 720

/** Bottom-right launch CTA + back to top, once the hero is out of view. */
export function StickyCta() {
  const { scrollY } = useScroll()
  const lenis = useLenis()
  const [visible, setVisible] = React.useState(false)
  const [closing, setClosing] = React.useState(false)
  const pathname = usePathname()

  React.useEffect(() => {
    const active = new Set<Element>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) active.add(entry.target)
        else active.delete(entry.target)
      }
      setClosing(active.size > 0)
    })
    document.querySelectorAll("[data-closing-cta], footer").forEach(element => observer.observe(element))
    return () => observer.disconnect()
  }, [pathname])

  useMotionValueEvent(scrollY, "change", (y) => setVisible(y > SHOW_AFTER_PX))

  function toTop() {
    if (lenis) lenis.scrollTo(0)
    else window.scrollTo({ top: 0, behavior: "smooth" })
  }

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={entrance}
          className="fixed right-3 bottom-3 z-40 flex items-center gap-2 sm:right-5 sm:bottom-5"
        >
          {!closing && <JoinSpace size="sm" className="group px-3.5 text-[0.8125rem]" />}
          <button
            type="button"
            onClick={toTop}
            aria-label="Back to top"
            className={cn(buttonVariants({ variant: "outline", size: "icon-sm" }))}
          >
            <Icon name="arrow-up" />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
