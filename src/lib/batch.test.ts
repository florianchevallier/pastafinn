import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models'
import { AxiosError, type AxiosResponse } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type BatchIO, remainingEntries, runBatch, undoPlan, verify, writtenEntries } from './batch'
import type { PlanEntry } from './plan'

const entry = (Id: string, status: PlanEntry['status'] = 'apply'): PlanEntry => ({
  item: { Id } as BaseItemDto,
  status,
  audio: 2,
  subtitle: 4,
  audioMissing: false,
  subtitleMissing: false,
  versionsDiffer: false,
})

function io(overrides: Partial<BatchIO> = {}) {
  const deps = {
    remember: vi.fn<BatchIO['remember']>(async () => {}),
    end: vi.fn<BatchIO['end']>(async () => {}),
    signal: new AbortController().signal,
    onProgress: vi.fn<BatchIO['onProgress']>(),
  }
  // overrides are vi.fn mocks too, so the mock-typed shape still holds
  return { ...deps, ...overrides } as typeof deps
}

describe('runBatch', () => {
  it('writes only the entries to apply, in order, and reports the others', async () => {
    const deps = io()
    const { results } = await runBatch(
      [entry('a'), entry('b', 'unchanged'), entry('c', 'noMatch'), entry('d', 'noRuntime'), entry('e')],
      deps,
    )

    expect(deps.remember.mock.calls.map(([item]) => item.Id)).toEqual(['a', 'e'])
    expect(deps.remember).toHaveBeenCalledWith(expect.objectContaining({ Id: 'a' }), 2, 4)
    expect(results).toEqual({ a: 'applied', b: 'unchanged', c: 'noMatch', d: 'skipped', e: 'applied' })
  })

  it('clears the session once, on the last item written', async () => {
    const deps = io()
    await runBatch([entry('a'), entry('b')], deps)
    expect(deps.end).toHaveBeenCalledTimes(1)
    expect(deps.end).toHaveBeenCalledWith(expect.objectContaining({ Id: 'b' }))
  })

  it('keeps going after a failure and does not end on the failed item', async () => {
    const deps = io({
      remember: vi.fn(async (item: BaseItemDto) => {
        if (item.Id === 'b') throw new Error('boom')
      }),
    })
    const { results } = await runBatch([entry('a'), entry('b')], deps)
    expect(results).toEqual({ a: 'applied', b: 'failed' })
    expect(deps.end).toHaveBeenCalledWith(expect.objectContaining({ Id: 'a' }))
  })

  it('stops on cancel and keeps what was already written', async () => {
    const controller = new AbortController()
    const deps = io({
      signal: controller.signal,
      remember: vi.fn(async () => controller.abort()),
    })
    const { results, stopped } = await runBatch([entry('a'), entry('b'), entry('c')], deps)
    expect(deps.remember).toHaveBeenCalledTimes(1)
    expect(results).toEqual({ a: 'applied', b: 'notReached', c: 'notReached' })
    expect(stopped).toBe('cancelled')
    expect(deps.end).toHaveBeenCalledWith(expect.objectContaining({ Id: 'a' }))
  })

  it('never touches the session when nothing was written', async () => {
    const deps = io({ remember: vi.fn(async () => Promise.reject(new Error('down'))) })
    await runBatch([entry('a', 'unchanged'), entry('b')], deps)
    expect(deps.end).not.toHaveBeenCalled()
  })

  it('reports progress after each item', async () => {
    const deps = io()
    await runBatch([entry('a'), entry('b')], deps)
    expect(deps.onProgress.mock.calls.map(([done, total]) => [done, total])).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ])
  })

  it('survives a failing end-of-batch call', async () => {
    const deps = io({ end: vi.fn(async () => Promise.reject(new Error('gone'))) })
    await expect(runBatch([entry('a')], deps)).resolves.toEqual({ results: { a: 'applied' } })
  })

  it('says so when only one of the two tracks was found', async () => {
    const missing = { subtitleMissing: true }
    const { results } = await runBatch(
      [
        { ...entry('a'), ...missing },
        { ...entry('b', 'unchanged'), ...missing },
      ],
      io(),
    )
    expect(results).toEqual({ a: 'partial', b: 'partial' })
  })
})

describe('losing the server', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const offline = new AxiosError('Network Error')
  const expired = new AxiosError('Unauthorized', undefined, undefined, undefined, { status: 401 } as AxiosResponse)

  it('gets over a short network drop', async () => {
    const deps = io({ remember: vi.fn<BatchIO['remember']>(async () => {}).mockRejectedValueOnce(offline) })
    const batch = runBatch([entry('a'), entry('b')], deps)
    await vi.runAllTimersAsync()
    expect(await batch).toEqual({ results: { a: 'applied', b: 'applied' }, stopped: undefined })
  })

  it('stops when the server stays out of reach, without trying the rest', async () => {
    const deps = io({ remember: vi.fn<BatchIO['remember']>().mockResolvedValueOnce(undefined).mockRejectedValue(offline) })
    const plan = [entry('a'), entry('b'), entry('c')]
    const batch = runBatch(plan, deps)
    await vi.runAllTimersAsync()
    const { results, stopped } = await batch
    expect(stopped).toBe('network')
    expect(results).toEqual({ a: 'applied', b: 'failed', c: 'notReached' })
    expect(remainingEntries([...plan, entry('added since')], results).map((p) => p.item.Id)).toEqual(['b', 'c'])
  })

  it('does not write again once cancelled', async () => {
    const controller = new AbortController()
    const deps = io({ signal: controller.signal, remember: vi.fn<BatchIO['remember']>().mockRejectedValue(offline) })
    const batch = runBatch([entry('a'), entry('b')], deps)
    controller.abort()
    await vi.runAllTimersAsync()
    expect(await batch).toEqual({ results: { a: 'failed', b: 'notReached' }, stopped: 'cancelled' })
    expect(deps.remember).toHaveBeenCalledTimes(1)
  })

  it('stops at once when the session has expired', async () => {
    const deps = io({ remember: vi.fn<BatchIO['remember']>().mockRejectedValue(expired) })
    const { stopped } = await runBatch([entry('a'), entry('b')], deps)
    expect(stopped).toBe('auth')
    expect(deps.remember).toHaveBeenCalledTimes(1)
  })
})

describe('after a batch', () => {
  const playing = (Id: string, DefaultAudioStreamIndex: number, DefaultSubtitleStreamIndex?: number): BaseItemDto => ({
    Id,
    MediaSources: [{ DefaultAudioStreamIndex, DefaultSubtitleStreamIndex }],
  })
  const plan = [{ ...entry('a'), item: playing('a', 1) }, { ...entry('b'), item: playing('b', 1, 3) }, entry('c', 'unchanged')]
  const results = { a: 'applied', b: 'applied', c: 'unchanged' } as const

  it('reports the tracks Jellyfin accepted but did not remember', () => {
    const written = writtenEntries(plan, results)
    expect(verify(written, results, [playing('a', 2, 4), playing('b', 1, 3)])).toEqual({ ...results, b: 'notKept' })
  })

  it('claims nothing it could not read back, and offers to finish it', () => {
    const written = writtenEntries(plan, results)
    expect(verify(written, results, [playing('a', 2, 4)])).toEqual({ ...results, b: 'unverified' })
    const unread = verify(written, results)
    expect(unread).toEqual({ a: 'unverified', b: 'unverified', c: 'unchanged' })
    expect(remainingEntries(plan, unread).map((p) => p.item.Id)).toEqual(['a', 'b'])
    expect(verify(written, unread, [playing('a', 2, 4), playing('b', 2, 4)])).toEqual(results)
  })

  it('undoes only what was written, back to the tracks of before', () => {
    const undo = undoPlan(writtenEntries(plan, results))
    expect(undo.map((p) => [p.item.Id, p.status, p.audio, p.subtitle])).toEqual([
      ['a', 'apply', 1, -1],
      ['b', 'apply', 1, 3],
    ])
  })
})
