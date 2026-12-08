import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { ToastProvider } from '@/components/ui/Toast'
import { bodyFont, headingFont } from './fonts'
import './globals.css'

export const metadata: Metadata = {
  title: 'Running Coach',
  description: 'Private endurance planning, built with care.',
  robots: { index: false, follow: false },
}

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={`${headingFont.variable} ${bodyFont.variable}`}>
      <body>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  )
}
