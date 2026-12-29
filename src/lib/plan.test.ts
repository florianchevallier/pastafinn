import type { BaseItemDto, MediaStream } from '@jellyfin/sdk/lib/generated-client/models'
import { describe, expect, it } from 'vitest'
import { SUBTITLES_OFF } from './match'
import { groupBySeason, KEEP, planFor, sameSeason } from './plan'

const streams: MediaStream[] = [
  { Index: 1, Type: 'Audio', Language: 'eng', Codec: 'aac' },
  { Index: 2, Type: 'Audio', Language: 'fra', Codec: 'ac3' },
  { Index: 3, Type: 'Subtitle', Language: 'eng' },
  { Index: 4, Type: 'Subtitle', Language: 'fra' },
]
const ep = (
  Id: string,
  s = streams,
  extra: Partial<BaseItemDto> = {},
  defaults = { a: 1, s: undefined as number | undefined },
): BaseItemDto => ({
  Id,
  RunTimeTicks: 1e10,
  MediaSources: [{ Id, MediaStreams: s, DefaultAudioStreamIndex: defaults.a, DefaultSubtitleStreamIndex: defaults.s }],
  ...extra,
})

describe('planFor', () => {
  const ref = ep('e1')
  const choice = { reference: ref, audio: 2, subtitle: 4, keyword: '' }

  it('applies matched tracks to every target', () => {
    const plan = planFor(choice, [ref, ep('e2')])
    expect(plan.map((p) => [p.status, p.audio, p.subtitle])).toEqual([
      ['apply', 2, 4],
      ['apply', 2, 4],
    ])
  })

  it('reports episodes already set as unchanged', () => {
    const [p] = planFor(choice, [ep('e2', streams, {}, { a: 2, s: 4 })])
    expect(p.status).toBe('unchanged')
  })

  it('keeps the current audio when only the subtitle matches', () => {
    const engOnly = streams.filter((s) => s.Language === 'eng' || s.Type === 'Subtitle')
    const [p] = planFor(choice, [ep('e2', engOnly)])
    expect(p).toMatchObject({ status: 'apply', audio: 1, subtitle: 4, audioMissing: true, subtitleMissing: false })
  })

  it('flags episodes where nothing matches', () => {
    const [p] = planFor(choice, [ep('e2', [{ Index: 1, Type: 'Audio', Language: 'jpn' }])])
    expect(p.status).toBe('noMatch')
  })

  it('turns subtitles off everywhere', () => {
    const [p] = planFor({ ...choice, subtitle: SUBTITLES_OFF }, [ep('e2', streams, {}, { a: 2, s: 3 })])
    expect(p).toMatchObject({ status: 'apply', subtitle: SUBTITLES_OFF })
  })

  it('leaves the subtitles on where the audio chosen with "off" is missing', () => {
    const japanese: MediaStream[] = [
      { Index: 1, Type: 'Audio', Language: 'jpn' },
      { Index: 2, Type: 'Subtitle', Language: 'fra' },
    ]
    const [p] = planFor({ ...choice, subtitle: SUBTITLES_OFF }, [ep('e2', japanese, {}, { a: 1, s: 2 })])
    expect(p).toMatchObject({ status: 'noMatch', audio: 1, subtitle: 2, audioMissing: true })
  })

  it('changes only the audio when the subtitles are left as is', () => {
    const plan = planFor({ ...choice, subtitle: KEEP }, [ep('e2', streams, {}, { a: 1, s: 3 }), ep('e3', streams, {}, { a: 2, s: 3 })])
    expect(plan.map((p) => [p.status, p.audio, p.subtitle])).toEqual([
      ['apply', 2, 3],
      ['unchanged', 2, 3],
    ])
  })

  it('changes only the subtitles when the audio is left as is', () => {
    const [p] = planFor({ ...choice, audio: KEEP }, [ep('e2')])
    expect(p).toMatchObject({ status: 'apply', audio: 1, subtitle: 4, audioMissing: false })
  })

  it('reports no match when the only requested track is missing', () => {
    const noFrenchAudio = streams.filter((s) => s.Index !== 2)
    const [p] = planFor({ ...choice, subtitle: KEEP }, [ep('e2', noFrenchAudio)])
    expect(p.status).toBe('noMatch')
  })

  it('has nothing to do when both are left as is, reference included', () => {
    const plan = planFor({ ...choice, audio: KEEP, subtitle: KEEP }, [ref, ep('e2')])
    expect(plan.map((p) => [p.status, p.audio, p.subtitle])).toEqual([
      ['unchanged', 1, SUBTITLES_OFF],
      ['unchanged', 1, SUBTITLES_OFF],
    ])
  })

  it('skips items without a known runtime', () => {
    const [p] = planFor(choice, [ep('e2', streams, { RunTimeTicks: null })])
    expect(p.status).toBe('noRuntime')
  })
})

it('warns when another version of the file numbers its tracks differently', () => {
  const source = (order: number[]) => ({
    MediaStreams: order.map((i, n) => ({ ...streams[i], Index: n + 1 })),
    DefaultAudioStreamIndex: 1,
  })
  const choice = { audio: 2, subtitle: 4, keyword: '' }
  const same = ep('same', streams, { MediaSources: [source([0, 1, 2, 3]), source([0, 1, 2, 3])] })
  const other = ep('other', streams, { MediaSources: [source([0, 1, 2, 3]), source([1, 0, 2, 3])] })
  const sdh = source([0, 1, 2, 3])
  sdh.MediaStreams[3].IsHearingImpaired = true
  const swapped = ep('sdh', streams, { MediaSources: [source([0, 1, 2, 3]), sdh] })
  expect(planFor({ ...choice, reference: same }, [same, other, swapped]).map((p) => p.versionsDiffer)).toEqual([false, true, true])
})

it('keeps episodes of an unknown season apart from the specials', () => {
  const special = ep('s', streams, { ParentIndexNumber: 0 })
  const unknown = ep('u', streams, { ParentIndexNumber: null })
  expect(groupBySeason([special, unknown])).toEqual([
    [0, [special]],
    [null, [unknown]],
  ])
  expect(sameSeason(special, unknown)).toBe(false)
})
