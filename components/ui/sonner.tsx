"use client"

import { useEffect, useRef } from "react"
import { usePathname } from "next/navigation"
import { useTheme } from "next-themes"
import { toast, Toaster as Sonner, ToasterProps } from "sonner"

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()
  const pathname = usePathname()
  const first = useRef(true)
  // L2-F7: a toast belongs to the page that raised it. Navigating away dismisses whatever is showing
  // instead of carrying an import/statement result onto the next page until it times out.
  useEffect(() => {
    if (first.current) { first.current = false; return }
    toast.dismiss()
  }, [pathname])

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
