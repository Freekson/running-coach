'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import type { UserRole } from '@prisma/client'
import { useRef, useState, useSyncExternalStore } from 'react'
import {
  ChevronDown,
  CalendarDays,
  Dumbbell,
  Heart,
  History,
  LayoutDashboard,
  ListOrdered,
  Settings,
  Shield,
  Target,
} from 'lucide-react'
import { useNavigationGuard } from './navigation-guard'
import styles from './app-shell.module.scss'

const sections = [
  { label: 'Dashboard', href: '/', icon: LayoutDashboard },
  { label: 'Training', href: '/training', icon: Dumbbell },
  { label: 'Health', href: '/health', icon: Heart },
  { label: 'Settings', href: '/settings', icon: Settings },
] as const

const desktopNavigationQuery = '(min-width: 769px)'
function subscribeToNavigationLayout(onChange: () => void) {
  const query = window.matchMedia(desktopNavigationQuery)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const desktopNavigation = () => window.matchMedia(desktopNavigationQuery).matches
const serverNavigation = () => true

function TrainingNavigation({ pathname }: { pathname: string }) {
  const planPage =
    pathname === '/plans' ||
    pathname.startsWith('/plans/') ||
    pathname.startsWith('/training/plan/') ||
    pathname.startsWith('/training/assessment/')
  const active =
    pathname === '/plans' ||
    pathname.startsWith('/plans/') ||
    pathname === '/calendar' ||
    pathname.startsWith('/calendar/') ||
    pathname === '/training' ||
    pathname.startsWith('/training/') ||
    pathname === '/goals' ||
    pathname.startsWith('/goals/')
  const desktop = useSyncExternalStore(
    subscribeToNavigationLayout,
    desktopNavigation,
    serverNavigation,
  )
  const [expandedOverride, setExpanded] = useState<boolean | null>(null)
  const expanded = expandedOverride ?? (active && desktop)
  const trigger = useRef<HTMLButtonElement>(null)
  const router = useRouter()
  const { requestLeave } = useNavigationGuard()
  return (
    <div
      className={styles.trainingGroup}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          event.preventDefault()
          setExpanded(false)
          trigger.current?.focus()
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className={styles.navLink}
        data-active={active || undefined}
        aria-expanded={expanded}
        aria-controls="training-navigation"
        onClick={() => setExpanded(!expanded)}
      >
        <Dumbbell size={20} strokeWidth={2} aria-hidden="true" focusable="false" />
        <span>Training</span>
        <ChevronDown
          className={styles.trainingChevron}
          size={16}
          strokeWidth={2}
          aria-hidden="true"
          focusable="false"
        />
      </button>
      <div
        id="training-navigation"
        className={styles.trainingSubmenu}
        data-expanded={expanded}
        aria-hidden={!expanded}
        inert={!expanded}
      >
        <div className={styles.trainingSubmenuContent}>
          <div className={styles.trainingSubmenuLinks}>
            {[
              { label: 'Goals', href: '/goals', icon: Target },
              { label: 'Plans', href: '/plans', icon: ListOrdered },
              { label: 'Calendar', href: '/calendar', icon: CalendarDays },
              { label: 'History', href: '/training', icon: History },
            ].map(({ label, href, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                className={styles.navLink}
                aria-current={
                  (
                    href === '/plans'
                      ? planPage
                      : href === '/training'
                        ? pathname === href || (pathname.startsWith(`${href}/`) && !planPage)
                        : pathname === href || pathname.startsWith(`${href}/`)
                  )
                    ? 'page'
                    : undefined
                }
                onNavigate={(event) => {
                  if (
                    pathname !== href &&
                    requestLeave(() => {
                      if (!desktop) setExpanded(false)
                      router.push(href)
                    })
                  ) {
                    event.preventDefault()
                    return
                  }
                  if (!desktop) setExpanded(false)
                }}
              >
                <Icon size={18} strokeWidth={2} aria-hidden="true" focusable="false" />
                <span>{label}</span>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export function AppNavigation({ role }: { role: UserRole }) {
  const pathname = usePathname()
  const router = useRouter()
  const { requestLeave } = useNavigationGuard()
  const links =
    role === 'ADMIN' ? [...sections, { label: 'Admin', href: '/admin', icon: Shield }] : sections

  return (
    <nav className={styles.navigation} aria-label="App navigation">
      {links.map(({ label, href, icon: Icon }) =>
        href === '/training' ? (
          <TrainingNavigation key={`training-${pathname}`} pathname={pathname} />
        ) : (
          <Link
            key={href}
            href={href}
            className={[styles.navLink, href === '/admin' && styles.adminLink]
              .filter(Boolean)
              .join(' ')}
            aria-current={pathname === href || pathname.startsWith(`${href}/`) ? 'page' : undefined}
            onNavigate={(event) => {
              if (pathname !== href && requestLeave(() => router.push(href))) event.preventDefault()
            }}
          >
            <Icon size={20} strokeWidth={2} aria-hidden="true" focusable="false" />
            <span>{label}</span>
          </Link>
        ),
      )}
    </nav>
  )
}
