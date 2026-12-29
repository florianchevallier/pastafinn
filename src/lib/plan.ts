import type { BaseItemDto, MediaStream } from '@jellyfin/sdk/lib/generated-client/models'
import { isSdh, matchStream, SUBTITLES_OFF } from './match'

/** Choice for a column: leave whatever each episode plays today. */
export const KEEP = -2

/** Season number of an episode, null when Jellyfin does not know it (0 is the specials). */
const seasonOf = (e: BaseItemDto) => e.ParentIndexNumber ?? null

export const sameSeason = (a: BaseItemDto, b: BaseItemDto) => seasonOf(a) === seasonOf(b)

/** Episodes grouped by season number, in server order. */
export function groupBySeason(pool: BaseItemDto[]) {
  const map = new Map<number | null, BaseItemDto[]>()
  for (const e of pool) {
    const s = seasonOf(e)
    map.set(s, [...(map.get(s) ?? []), e])
  }
  return [...map.entries()]
}

export const streamsOf = (item: BaseItemDto): MediaStream[] => item.MediaSources?.[0]?.MediaStreams ?? []

/** Tracks Jellyfin will currently pick for this user (remembered choice, else file/user defaults). */
export function currentTracks(item: BaseItemDto) {
  const source = item.MediaSources?.[0]
  return {
    audio: source?.DefaultAudioStreamIndex ?? null,
    subtitle: source?.DefaultSubtitleStreamIndex ?? SUBTITLES_OFF,
  }
}

export interface Choice {
  reference: BaseItemDto
  /** Index of the chosen audio stream in the reference file, KEEP, or null when the file has no audio. */
  audio: number | null
  /** Index of the chosen subtitle stream in the reference file, SUBTITLES_OFF or KEEP. */
  subtitle: number
  keyword: string
}

type PlanStatus = 'apply' | 'unchanged' | 'noMatch' | 'noRuntime'

export interface PlanEntry {
  item: BaseItemDto
  status: PlanStatus
  audio: number | null
  subtitle: number
  audioMissing: boolean
  subtitleMissing: boolean
  /** The file has other versions, where the same track numbers are other tracks. */
  versionsDiffer: boolean
}

/** Jellyfin remembers one pair of track numbers per item, and uses it for every version of the file. */
function versionsDiffer(item: BaseItemDto, audio: number | null, subtitle: number) {
  const chosen = streamsOf(item).filter((s) => s.Index === audio || s.Index === subtitle)
  const others = item.MediaSources?.slice(1) ?? []
  return others.some((o) =>
    chosen.some((s) => {
      const there = o.MediaStreams?.find((x) => x.Index === s.Index)
      return !there || isSdh(there) !== isSdh(s) || matchStream(s, [there]) === null
    }),
  )
}

/** Works out, without touching the server, what applying `choice` does to each target. */
export function planFor(choice: Choice, targets: BaseItemDto[]): PlanEntry[] {
  const refStreams = streamsOf(choice.reference)
  const refAudio = refStreams.find((s) => s.Type === 'Audio' && s.Index === choice.audio)
  const refSub = refStreams.find((s) => s.Type === 'Subtitle' && s.Index === choice.subtitle)

  return targets.map((item) => {
    const current = currentTracks(item)
    const isRef = item.Id === choice.reference.Id
    const streams = streamsOf(item)

    // The reference gets the very tracks picked in it, the others the closest ones they have. Null leaves the episode as is.
    const find = (ref: MediaStream | undefined) => (!ref ? null : isRef ? (ref.Index ?? null) : matchStream(ref, streams, choice.keyword))
    const audioMatch = find(refAudio)
    const subMatch = choice.subtitle === SUBTITLES_OFF ? SUBTITLES_OFF : find(refSub)

    const audioMissing = !!refAudio && audioMatch === null
    const subtitleMissing = !!refSub && subMatch === null
    // "Off" was chosen to go with the chosen audio. Without that audio, the subtitles may be all the viewer understands.
    const keepSubtitle = audioMissing && choice.subtitle === SUBTITLES_OFF
    // Whatever did not match keeps what Jellyfin picks today.
    const audio = audioMatch ?? current.audio
    const subtitle = keepSubtitle ? current.subtitle : (subMatch ?? current.subtitle)

    let status: PlanStatus = 'apply'
    if (!item.RunTimeTicks) status = 'noRuntime'
    else if ((audioMissing || subtitleMissing) && audioMatch === null && (subMatch === null || keepSubtitle)) status = 'noMatch'
    else if (audio === current.audio && subtitle === current.subtitle) status = 'unchanged'

    return { item, status, audio, subtitle, audioMissing, subtitleMissing, versionsDiffer: versionsDiffer(item, audio, subtitle) }
  })
}
