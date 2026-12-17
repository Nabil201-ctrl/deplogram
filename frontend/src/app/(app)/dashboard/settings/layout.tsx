import { SettingsNav } from "@/features/account/components/settings-nav"

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid content-start">
      <SettingsNav />
      {children}
    </div>
  )
}
