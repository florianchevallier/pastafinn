import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models'
import { useEffect, useRef, useState } from 'react'
import { type Results, runBatch, type StopReason, undoPlan, verify, writtenEntries } from '@/lib/batch'
import { endCheckIns, getSession, rememberTracks, useApi } from '@/lib/jellyfin'
import type { PlanEntry } from '@/lib/plan'

export interface BatchState {
  running: boolean
  done: number
  total: number
  stopped?: StopReason
  results: Results
  /** Everything written since the last choice, as planned: what undo has to put back. */
  written: PlanEntry[]
  /** Set after an undo. Incomplete: `written` holds what is still to put back. */
  undo?: 'done' | 'incomplete'
}

const idle: BatchState = { running: false, done: 0, total: 0, results: {}, written: [] }

/** `refetch` resolves to the items as the server has them now, or undefined when it cannot be reached. */
export function useBatchApply(refetch: () => Promise<BaseItemDto[] | undefined>) {
  const { api, session } = useApi()
  const [state, setState] = useState<BatchState>(idle)
  const abort = useRef<AbortController | null>(null)

  // Leaving the page stops the batch: nothing is written without its progress and cancel button on screen.
  useEffect(() => () => abort.current?.abort(), [])

  /** Returns null when a batch is already running. */
  async function write(plan: PlanEntry[], before: BatchState) {
    if (abort.current) return null
    const controller = new AbortController()
    abort.current = controller
    const { results, stopped } = await runBatch(plan, {
      remember: (item, audio, subtitle) => rememberTracks(api, item, audio, subtitle),
      end: (item) => endCheckIns(api, item),
      signal: controller.signal,
      onProgress: (done, total, partial) =>
        setState({ ...before, running: true, done, total, stopped: undefined, results: { ...before.results, ...partial } }),
    })
    // Signed out meanwhile: a request with the old token would be refused, and sign out whoever came next.
    const fresh = stopped === 'network' || getSession() !== session ? undefined : await refetch()
    abort.current = null
    return { results, stopped: fresh ? stopped : (stopped ?? 'network'), fresh }
  }

  /** Applies a plan. After a stop or failures, run the remaining entries: results and undo add up. */
  async function run(plan: PlanEntry[]) {
    const before = state.undo ? idle : state
    const outcome = await write(plan, before)
    if (!outcome) return
    const retried = new Set(before.written.map((p) => p.item.Id))
    const written = [...before.written, ...writtenEntries(plan, outcome.results).filter((p) => !retried.has(p.item.Id))]
    const results = verify(written, { ...before.results, ...outcome.results }, outcome.fresh)
    setState((s) => ({
      ...s,
      running: false,
      stopped: outcome.stopped,
      written,
      results,
    }))
  }

  async function undo() {
    const plan = undoPlan(state.written)
    const outcome = await write(plan, idle)
    if (!outcome) return
    const results = verify(plan, outcome.results, outcome.fresh)
    const left = state.written.filter((p) => results[p.item.Id!] !== 'applied')
    // Fully restored: back to the choice, as before applying. Otherwise undo stays available for the rest.
    if (left.length === 0) setState({ ...idle, undo: 'done' })
    else
      setState({
        ...idle,
        undo: 'incomplete',
        stopped: outcome.stopped,
        written: left,
        results: Object.fromEntries(left.map((p) => [p.item.Id!, 'failed'])),
      })
  }

  return {
    state,
    run,
    undo,
    cancel: () => abort.current?.abort(),
    reset: () => setState(idle),
  }
}
