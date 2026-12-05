"use client"

import * as React from "react"
import { motion, useReducedMotion } from "motion/react"
import { useSyncExternalStore } from "react"

import { entrance, VIEWPORT } from "@/lib/motion"

/** Client detection: SSR renders visible content; client mounts then animates in. */
const subscribe = () => () => {}
const getServerSnapshot = () => false
const getSnapshot = () => true

type FadeInUpProps = {
  children: React.ReactNode
  className?: string
  delay?: number
  /** Travel distance in px (16–24 per the motion spec). */
  distance?: number
}

/** Default entrance: fade + rise into view, once. */
export function FadeInUp({ children, className, delay = 0, distance = 20 }: FadeInUpProps) {
  const reduceMotion = useReducedMotion()
  const isClient = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  return (
    <motion.div
      className={className}
      initial={isClient ? { opacity: 0, y: reduceMotion ? 0 : distance } : false}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={VIEWPORT}
      transition={{ ...entrance, delay }}
    >
      {children}
    </motion.div>
  )
}
