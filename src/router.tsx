import { createHashHistory, createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/AppShell'
import { RouteError } from '@/components/States'
import { configuredServer, findServer, getSession } from '@/lib/jellyfin'
import { LoginPage, LoginPending } from '@/routes/LoginPage'

const rootRoute = createRootRoute({ component: Outlet })

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (s: Record<string, unknown>): { expired?: boolean; returnTo?: string } => ({
    expired: s.expired === true,
    returnTo:
      typeof s.returnTo === 'string' && /^\/(?:(?:library|title)\/[\w-]+)?(?:\?[^#\\]*)?$/.test(s.returnTo) ? s.returnTo : undefined,
  }),
  beforeLoad: () => {
    if (getSession()) throw redirect({ to: '/' })
  },
  loader: async () => {
    const address = await configuredServer()
    // Out of reach: the page falls back to the address form, filled in.
    return { address, server: address ? await findServer(address).catch(() => null) : null }
  },
  pendingMs: 200,
  pendingComponent: LoginPending,
  component: LoginPage,
})

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: ({ location }) => {
    if (!getSession()) throw redirect({ to: '/login', search: { returnTo: location.href } })
  },
  component: AppShell,
  errorComponent: RouteError,
})

const searchQuery = (s: Record<string, unknown>): { q?: string } => (typeof s.q === 'string' && s.q ? { q: s.q } : {})

const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  validateSearch: searchQuery,
  component: lazyRouteComponent(() => import('@/routes/HomePage'), 'HomePage'),
})

const libraryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/library/$libraryId',
  validateSearch: searchQuery,
  component: lazyRouteComponent(() => import('@/routes/LibraryPage'), 'LibraryPage'),
})

const titleRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/title/$itemId',
  component: lazyRouteComponent(() => import('@/routes/TitlePage'), 'TitlePage'),
})

export const router = createRouter({
  routeTree: rootRoute.addChildren([loginRoute, appRoute.addChildren([homeRoute, libraryRoute, titleRoute])]),
  // Hash URLs work on GitHub Pages and any static host without rewrite rules.
  history: createHashHistory(),
  defaultPreload: 'intent',
  scrollRestoration: true,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
