import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models'
import { cn } from 'cn'
import { ArrowRight, Check, CircleAlert, CircleMinus, CircleX, Crosshair } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { type ResultStatus, type Results, settledStatus } from '@/lib/batch'
import { episodeCode, shortStream } from '@/lib/format'
import { type Lang, type MessageKey, useI18n } from '@/lib/i18n'
import { SUBTITLES_OFF } from '@/lib/match'
import type { PlanEntry } from '@/lib/plan'
import { currentTracks, groupBySeason, streamsOf } from '@/lib/plan'

interface Labels {
  off: string
  forced: string
  sdh: string
}

function trackPair(item: BaseItemDto, audio: number | null, subtitle: number, lang: Lang, labels: Labels) {
  const streams = streamsOf(item)
  const a = shortStream(
    streams.find((s) => s.Index === audio),
    lang,
    labels,
  )
  const s =
    subtitle === SUBTITLES_OFF
      ? labels.off
      : shortStream(
          streams.find((x) => x.Index === subtitle),
          lang,
          labels,
        )
  return `${a ?? '—'} / ${s ?? '—'}`
}

export function EpisodeList({
  pool,
  plan,
  results,
  referenceId,
  onPickReference,
  disabled,
}: {
  pool: BaseItemDto[]
  plan: PlanEntry[]
  results: Results
  referenceId: string
  onPickReference: (id: string) => void
  disabled: boolean
}) {
  const { t, lang } = useI18n()
  const planById = new Map(plan.map((p) => [p.item.Id!, p]))
  const labels = { off: t('menu.off'), forced: t('menu.forced'), sdh: t('menu.sdh') }
  const statusById = new Map(pool.map((ep) => [ep.Id!, statusOf(planById.get(ep.Id!), results[ep.Id!])]))
  const toCheck = pool.filter((ep) => statusById.get(ep.Id!)?.check)
  const [onlyToCheck, setOnlyToCheck] = useState(false)
  const shown = onlyToCheck && toCheck.length ? toCheck : pool

  return (
    <section
      aria-labelledby="episodes-title"
      className="flex min-h-0 flex-col rounded-2xl border border-border bg-background/60 backdrop-blur-xl lg:max-h-[calc(100dvh-8rem)] lg:sticky lg:top-20"
    >
      <div className="flex min-h-13 items-center justify-between gap-3 border-b border-border px-5 py-2">
        <h2 id="episodes-title" className="text-xs font-semibold tracking-[0.18em] text-muted-foreground uppercase">
          {t('episodes.title')}
        </h2>
        {toCheck.length > 0 && (
          <Button
            type="button"
            size="sm"
            variant={shown === toCheck ? 'secondary' : 'ghost'}
            aria-pressed={shown === toCheck}
            onClick={() => setOnlyToCheck(shown !== toCheck)}
            className="text-warning"
          >
            <CircleAlert aria-hidden />
            {t('episodes.toCheck', { n: toCheck.length })}
          </Button>
        )}
      </div>
      <div className="min-h-0 overflow-y-auto">
        {groupBySeason(shown).map(([season, eps]) => (
          <div key={season}>
            <h3 className="sticky top-0 z-10 bg-background/95 px-5 py-2 text-sm font-medium backdrop-blur">
              {eps[0].SeasonName ?? `S${season}`}
            </h3>
            <ul>
              {eps.map((ep) => {
                const p = planById.get(ep.Id!)
                const result = results[ep.Id!]
                const status = statusById.get(ep.Id!)
                const cur = currentTracks(ep)
                const isRef = ep.Id === referenceId
                return (
                  <li
                    key={ep.Id}
                    className={cn(
                      'group flex items-center gap-3 border-t border-border/50 px-5 py-2.5',
                      isRef && 'bg-primary/[0.07]',
                      !p && 'opacity-55',
                    )}
                  >
                    <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground tabular">{episodeCode(ep) ?? '—'}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">{ep.Name}</p>
                      <p className="text-xs text-pretty break-words text-muted-foreground">
                        {trackPair(ep, cur.audio, cur.subtitle, lang, labels)}
                        {p && p.status === 'apply' && !result && (
                          <>
                            <ArrowRight className="mx-1 inline size-3 text-primary" aria-label={t('episodes.willGet')} />
                            <span className="text-foreground">{trackPair(ep, p.audio, p.subtitle, lang, labels)}</span>
                          </>
                        )}
                      </p>
                      {status?.check && <p className={cn('mt-0.5 text-xs text-pretty', status.cls)}>{t(status.label)}</p>}
                    </div>
                    {status && (
                      <span className={cn('shrink-0', status.cls)}>
                        <status.Icon className="size-4" aria-hidden />
                        {!status.check && <span className="sr-only">{t(status.label)}</span>}
                      </span>
                    )}
                    {!isRef && (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => onPickReference(ep.Id!)}
                        aria-label={`${t('episodes.setReference')}: ${episodeCode(ep) ?? ep.Name}`}
                        title={t('episodes.setReference')}
                        className="rounded-md p-1 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 disabled:invisible max-lg:opacity-60"
                      >
                        <Crosshair className="size-4" aria-hidden />
                      </button>
                    )}
                    {isRef && <Crosshair className="m-1 size-4 shrink-0 text-primary" aria-label={t('menu.reference')} />}
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  )
}

interface EpisodeStatus {
  Icon: typeof Check
  cls: string
  label: MessageKey
  /** Needs a look: spelled out in the row and kept by the "to check" filter. */
  check?: boolean
}

const STATUS: Record<Exclude<ResultStatus, 'partial'>, EpisodeStatus> = {
  applied: { Icon: Check, cls: 'text-success', label: 'episodes.applied' },
  unchanged: { Icon: Check, cls: 'text-muted-foreground', label: 'episodes.unchanged' },
  noMatch: { Icon: CircleAlert, cls: 'text-warning', label: 'episodes.noMatchKept', check: true },
  skipped: { Icon: CircleMinus, cls: 'text-muted-foreground', label: 'menu.noRuntime', check: true },
  unverified: { Icon: CircleAlert, cls: 'text-warning', label: 'episodes.unverified', check: true },
  notReached: { Icon: CircleMinus, cls: 'text-muted-foreground', label: 'episodes.notReached', check: true },
  failed: { Icon: CircleX, cls: 'text-destructive', label: 'episodes.failed', check: true },
  notKept: { Icon: CircleX, cls: 'text-destructive', label: 'episodes.notKeptHint', check: true },
}

const VERSIONS: EpisodeStatus = { Icon: CircleAlert, cls: 'text-warning', label: 'episodes.versions', check: true }

/** The outcome once there is one; before that, only what the viewer should know before applying. */
function statusOf(plan: PlanEntry | undefined, result: ResultStatus | undefined): EpisodeStatus | undefined {
  const missing = plan && (plan.audioMissing || plan.subtitleMissing)
  const status = result ?? (missing && plan.status === 'apply' ? 'partial' : plan && settledStatus(plan))
  if (plan?.versionsDiffer && (!status || status === 'applied' || status === 'unchanged')) return VERSIONS
  if (!status || (!result && status === 'unchanged')) return
  if (status !== 'partial') return STATUS[status]
  return {
    Icon: CircleAlert,
    cls: 'text-warning',
    label: plan?.audioMissing ? 'episodes.noAudioMatch' : 'episodes.noSubtitleMatch',
    check: true,
  }
}
