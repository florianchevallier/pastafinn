import type { MediaStream } from '@jellyfin/sdk/lib/generated-client/models'

/** Jellyfin's index for "subtitles off". */
export const SUBTITLES_OFF = -1

const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase()

/** One code per language: files mix "fr", "fre" and "fra". Empty when unknown. */
function language(value: MediaStream['Language']) {
  const code = norm(value)
  if (!code || code === 'und') return ''
  try {
    return Intl.getCanonicalLocales(code)[0]
  } catch {
    return code
  }
}

const commentary = (stream: MediaStream) => norm(stream.Title).includes('comment') || norm(stream.DisplayTitle).includes('comment')

// Many files only say it in the title and leave the flag unset.
export const isForced = (s: MediaStream) => !!s.IsForced || /\bforc(ed|é)/i.test(s.Title ?? '')
export const isSdh = (s: MediaStream) => !!s.IsHearingImpaired || /\b(sdh|sme|cc)\b/i.test(s.Title ?? '')

/**
 * Finds the stream in `candidates` that best matches `reference` (same type only).
 * `keyword`, when set, restricts candidates to streams whose title contains it.
 * Returns the matching stream index, or null when nothing matches.
 */
export function matchStream(reference: MediaStream, candidates: MediaStream[], keyword = ''): number | null {
  const kw = norm(keyword)
  const hasKeyword = (s: MediaStream) => !kw || norm(s.Title).includes(kw) || norm(s.DisplayTitle).includes(kw)
  const title = norm(reference.Title)
  const lang = language(reference.Language)
  let best = null
  let bestScore = -1

  for (const stream of candidates) {
    if (stream.Index == null || stream.Type !== reference.Type) continue
    // Forced subtitles only cover foreign-language lines, and a commentary is no dub: neither ever stands in for the other.
    if (isForced(stream) !== isForced(reference)) continue
    if (commentary(stream) !== commentary(reference)) continue
    if (!hasKeyword(stream)) continue

    const candidateLang = language(stream.Language)
    const sameTitle = norm(stream.Title) === title
    if (lang && candidateLang) {
      if (lang !== candidateLang) continue
    } else if (!sameTitle || (!title && lang !== candidateLang)) {
      continue
    }

    // Each preference outweighs all lower preferences combined.
    const score =
      (sameTitle ? 16 : 0) +
      (isSdh(stream) === isSdh(reference) ? 8 : 0) +
      (norm(stream.Codec) === norm(reference.Codec) ? 4 : 0) +
      (!!stream.IsExternal === !!reference.IsExternal ? 2 : 0) +
      (stream.Index === reference.Index ? 1 : 0)
    if (score > bestScore) {
      best = stream.Index
      bestScore = score
    }
  }
  return best
}
