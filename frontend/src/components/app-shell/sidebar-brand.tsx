"use client"

import Link from "next/link"

import { NodeGraph } from "@/components/shared/node-graph"
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar"

export function SidebarBrand() {
  const { setOpenMobile } = useSidebar()

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size="lg" render={<Link href="/dashboard" onClick={() => setOpenMobile(false)} />} tooltip="Deplogram" className="gap-1 hover:bg-transparent group-data-[collapsible=icon]:justify-center">
          <span className="flex size-8 shrink-0 items-center justify-center [&_svg]:size-6!">
            <NodeGraph layout="mark" size="mark" state="live" className="size-6" />
          </span>
          <span className="font-heading text-xl font-semibold tracking-[-0.055em] group-data-[collapsible=icon]:hidden">Deplogram</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
