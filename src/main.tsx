import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { classifyError, expireSession, getSession, subscribeSession } from '@/lib/jellyfin'
import { router } from './router'
import './index.css'

function handleError(error: unknown) {
  if (classifyError(error) === 'auth') expireSession()
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: handleError }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      // A mutation can finish after its session has been cleared.
      const active = queryClient.getMutationCache().getAll()
      if (active.some((entry) => entry === mutation)) handleError(error)
    },
  }),
  defaultOptions: {
    // A Jellyfin on the local network answers even when the browser believes it is offline.
    mutations: { networkMode: 'always' },
    queries: {
      networkMode: 'always',
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (n, err) => classifyError(err) !== 'auth' && n < 2,
    },
  },
})

subscribeSession((expired) => {
  queryClient.clear()
  if (!getSession()) {
    const search = expired ? { expired: true, returnTo: router.state.location.href } : {}
    void router.navigate({ to: '/login', search, replace: true })
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
)
