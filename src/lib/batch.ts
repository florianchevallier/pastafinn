import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models'
import { classifyError } from './jellyfin'
import { currentTracks, type PlanEntry } from './plan'

/**
 * `partial`: one of the two chosen tracks has no match there. `notKept`: accepted by Jellyfin, but not remembered.
 * `unverified`: written, but the server could not be read again to make sure.
 */
export type ResultStatus = 'applied' | 'partial' | 'unchanged' | 'noMatch' | 'skipped' | 'failed' | 'notKept' | 'unverified' | 'notReached'
export type Results = Record<string, ResultStatus>
export type StopReason = 'cancelled' | 'auth' | 'network'

export interface BatchIO {
  remember: (item: BaseItemDto, audio: number | null, subtitle: number) => Promise<unknown>
  end: (item: BaseItemDto) => Promise<unknown>
  signal: AbortSignal
  onProgress: (done: number, total: number, results: Results) => void
}

const RETRY_MS = 1000

const isPartial = (p: PlanEntry) => p.audioMissing || p.subtitleMissing

/** What there is to say about an entry nothing will be written for, undefined for the others. */
export function settledStatus(p: PlanEntry): ResultStatus | undefined {
  if (p.status === 'noRuntime') return 'skipped'
  if (p.status === 'noMatch') return 'noMatch'
  if (p.status === 'unchanged') return isPartial(p) ? 'partial' : 'unchanged'
}

/**
 * Writes the planned tracks one item at a time, then clears the session's "now playing" entry once.
 * A failed item does not stop the batch, losing the server or the session does: everything after would fail too.
 * Stopping keeps what was already written.
 */
export async function runBatch(plan: PlanEntry[], io: BatchIO) {
  const results: Results = {}
  for (const p of plan) {
    const settled = settledStatus(p)
    if (settled) results[p.item.Id!] = settled
  }
  const todo = plan.filter((p) => p.status === 'apply')
  io.onProgress(0, todo.length, { ...results })

  let last: PlanEntry | undefined
  let stopped: StopReason | undefined
  // One item after the other, never in parallel: each check-in moves the session's "now playing" item.
  async function apply(i: number): Promise<void> {
    const p = todo[i]
    if (!p) return
    if (io.signal.aborted) {
      stopped = 'cancelled'
      return
    }
    const write = () => io.remember(p.item, p.audio, p.subtitle)
    try {
      await write().catch(async (err: unknown) => {
        if (classifyError(err) !== 'network') throw err
        // A short Wi-Fi drop should not end the batch, and writing the same tracks twice is harmless.
        await new Promise((r) => setTimeout(r, RETRY_MS))
        if (io.signal.aborted) throw err
        return write()
      })
      results[p.item.Id!] = isPartial(p) ? 'partial' : 'applied'
      last = p
    } catch (err) {
      results[p.item.Id!] = 'failed'
      const kind = classifyError(err)
      if (kind !== 'generic') stopped = io.signal.aborted ? 'cancelled' : kind
    }
    io.onProgress(i + 1, todo.length, { ...results })
    if (!stopped) return apply(i + 1)
  }
  await apply(0)
  // Best effort: a stale "now playing" entry is harmless since every check-in carried a position.
  if (last) await io.end(last.item).catch(() => {})
  for (const p of todo) results[p.item.Id!] ??= 'notReached'
  return { results, stopped }
}

// Writing the same tracks again is harmless, so finishing also covers what could not be verified.
const TO_FINISH: ResultStatus[] = ['failed', 'notReached', 'notKept', 'unverified']

/** Entries a batch wrote to the server, going by the results it returned. */
export const writtenEntries = (plan: PlanEntry[], results: Results) =>
  plan.filter((p) => p.status === 'apply' && ['applied', 'partial'].includes(results[p.item.Id!]))

/** Entries a batch still has to write. Goes by its results: an episode added since then was never part of it. */
export const remainingEntries = (plan: PlanEntry[], results: Results) =>
  plan.filter((p) => p.status === 'apply' && TO_FINISH.includes(results[p.item.Id!]))

/**
 * Settles what was written by what the server reports now: Jellyfin answers 204 even when it ignores the tracks.
 * Without `fresh` items (server out of reach), nothing is claimed.
 */
export function verify(written: PlanEntry[], results: Results, fresh: BaseItemDto[] = []): Results {
  const now = new Map(fresh.map((item) => [item.Id, currentTracks(item)]))
  const verified = { ...results }
  for (const p of written) {
    const tracks = now.get(p.item.Id)
    if (!tracks) verified[p.item.Id!] = 'unverified'
    else if (tracks.audio !== p.audio || tracks.subtitle !== p.subtitle) verified[p.item.Id!] = 'notKept'
    else verified[p.item.Id!] = isPartial(p) ? 'partial' : 'applied'
  }
  return verified
}

/** The plan that puts back the tracks each entry had when it was planned. */
export const undoPlan = (written: PlanEntry[]): PlanEntry[] =>
  written.map((p) => ({ ...p, ...currentTracks(p.item), audioMissing: false, subtitleMissing: false }))
