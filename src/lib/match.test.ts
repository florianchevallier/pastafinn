import type { MediaStream } from '@jellyfin/sdk/lib/generated-client/models'
import { describe, expect, it } from 'vitest'
import { matchStream } from './match'

const audio = (Index: number, s: Partial<MediaStream>): MediaStream => ({ Index, Type: 'Audio', ...s })
const sub = (Index: number, s: Partial<MediaStream>): MediaStream => ({ Index, Type: 'Subtitle', ...s })

describe('matchStream', () => {
  const ref = audio(2, { Language: 'fra', Title: 'Français', Codec: 'ac3' })

  it('matches the exact same track even at another index', () => {
    const eps = [audio(1, { Language: 'eng', Codec: 'aac' }), audio(3, { Language: 'fra', Title: 'Français', Codec: 'ac3' })]
    expect(matchStream(ref, eps)).toBe(3)
  })

  it('prefers title + language over a language-only hit', () => {
    const eps = [audio(1, { Language: 'fra', Title: 'VF', Codec: 'ac3' }), audio(2, { Language: 'fra', Title: 'Français', Codec: 'aac' })]
    expect(matchStream(ref, eps)).toBe(2)
  })

  it('falls back to language when titles differ everywhere', () => {
    const eps = [audio(1, { Language: 'eng' }), audio(4, { Language: 'fra', Title: 'VF' })]
    expect(matchStream(ref, eps)).toBe(4)
  })

  it('keeps forced subtitles apart from full ones', () => {
    const forced = sub(5, { Language: 'fra', IsForced: true })
    const eps = [sub(3, { Language: 'fra' }), sub(4, { Language: 'fra', IsForced: true })]
    expect(matchStream(forced, eps)).toBe(4)
  })

  it('never falls back from full to forced subtitles, even with the same title', () => {
    const full = sub(5, { Language: 'fra', Title: 'Français' })
    expect(matchStream(full, [sub(3, { Language: 'fra', Title: 'Français', IsForced: true })])).toBeNull()
  })

  it('breaks ties with the reference index', () => {
    const r = sub(4, { Language: 'eng' })
    expect(matchStream(r, [sub(3, { Language: 'eng' }), sub(4, { Language: 'eng' })])).toBe(4)
  })

  it('never crosses stream types', () => {
    expect(matchStream(ref, [sub(2, { Language: 'fra', Title: 'Français' })])).toBeNull()
  })

  it('returns null when nothing matches', () => {
    expect(matchStream(ref, [audio(1, { Language: 'eng' })])).toBeNull()
  })

  it('applies the keyword filter', () => {
    const r = sub(3, { Language: 'eng' })
    const eps = [sub(3, { Language: 'eng', Title: 'Full' }), sub(4, { Language: 'eng', Title: 'SDH' })]
    expect(matchStream(r, eps, 'sdh')).toBe(4)
    expect(matchStream(r, eps, 'nope')).toBeNull()
  })

  it('rejects different known languages even with identical titles', () => {
    expect(matchStream(ref, [{ ...ref, Language: 'eng' }])).toBeNull()
  })

  it.each([
    ['fre', 'fr'],
    ['fra', 'fre'],
    ['ger', 'deu'],
    ['deu', 'de'],
    ['bad_code', 'BAD_CODE'],
  ])('matches %s with %s', (a, b) => {
    expect(matchStream(audio(1, { Language: a }), [audio(2, { Language: b })])).toBe(2)
  })

  it('keeps invalid codes distinct', () => {
    expect(matchStream(audio(1, { Language: 'bad_code' }), [audio(2, { Language: 'other_code' })])).toBeNull()
  })

  it('requires an equal nonempty title when only one language is known', () => {
    const unknown = audio(3, { Language: 'und', Title: ' français ' })
    expect(matchStream(ref, [unknown])).toBe(3)
    expect(matchStream(unknown, [ref])).toBe(2)
    expect(matchStream(ref, [audio(3, { Title: 'VF' })])).toBeNull()
    expect(matchStream(audio(1, { Language: 'fr' }), [audio(2, {})])).toBeNull()
    expect(matchStream(audio(1, {}), [audio(2, { Language: 'fr' })])).toBeNull()
  })

  it('requires equal titles, including empty ones, when both languages are unknown', () => {
    const unknown = audio(1, { Language: ' UND ' })
    expect(matchStream(unknown, [audio(2, { Language: '' })])).toBe(2)
    expect(matchStream(unknown, [audio(2, { Title: 'VF' })])).toBeNull()
    expect(matchStream({ ...unknown, Title: 'VF' }, [audio(2, { Title: 'VF' })])).toBe(2)
  })

  it('never swaps commentary and regular tracks', () => {
    const commentary = audio(1, { Language: 'fr', Title: 'COMMENTAIRE' })
    expect(matchStream(ref, [commentary])).toBeNull()
    expect(matchStream(commentary, [ref])).toBeNull()
  })

  it('reads "forced" and "SDH" in the title when the file does not flag them', () => {
    const full = sub(2, { Language: 'fr', Title: 'Français' })
    expect(matchStream(full, [sub(2, { Language: 'fr', Title: 'Français (forcés)' })])).toBeNull()
    expect(matchStream(full, [sub(2, { Language: 'fr', Title: 'French SDH' }), sub(3, { Language: 'fr', Title: 'French' })])).toBe(3)
  })

  it.each([
    ['title over SDH', { Title: 'Full' }, { IsHearingImpaired: false }],
    ['SDH over codec', { IsHearingImpaired: false }, { Codec: 'ass' }],
    ['codec over external status', { Codec: 'ass' }, { IsExternal: false }],
    ['external status over index', { IsExternal: false }, {}],
  ] as const)('prefers %s', (_, weaker, stronger) => {
    const track = sub(2, { Language: 'fr', Title: 'VF', IsHearingImpaired: true, Codec: 'srt', IsExternal: true })
    const candidates = [
      { ...track, ...weaker },
      { ...track, ...stronger, Index: 3 },
    ]
    expect(matchStream(track, candidates)).toBe(3)
  })
})
