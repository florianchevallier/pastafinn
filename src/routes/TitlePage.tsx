import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models'
import { useBlocker, useParams, useRouter } from '@tanstack/react-router'
import { cn } from 'cn'
import { ArrowLeft, AudioLines, Captions, RotateCcw, Undo2, X } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { EpisodeList } from '@/components/EpisodeList'
import { SettingsBanner } from '@/components/SettingsBanner'
import { EmptyState, ErrorNote } from '@/components/States'
import { TrackColumn, type TrackOption } from '@/components/TrackColumn'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { type BatchState, useBatchApply } from '@/hooks/useBatchApply'
import { type ResultStatus, remainingEntries } from '@/lib/batch'
import { describeStream, episodeCode } from '@/lib/format'
import { type Lang, type MessageKey, useI18n } from '@/lib/i18n'
import { imageUrl, useApi } from '@/lib/jellyfin'
import { isForced, isSdh, SUBTITLES_OFF } from '@/lib/match'
import { currentTracks, groupBySeason, KEEP, type PlanEntry, planFor, sameSeason, streamsOf } from '@/lib/plan'
import { useEpisodes, useItem } from '@/lib/queries'

type Scope = 'episode' | 'season' | 'series'

export function TitlePage() {
  const { t } = useI18n()
  const { itemId } = useParams({ from: '/app/title/$itemId' })
  const item = useItem(itemId)
  const isSeries = item.data?.Type === 'Series'
  const episodes = useEpisodes(isSeries ? itemId : undefined)

  if (item.isPending) return <TitleSkeleton />
  // Only when there is nothing to show: a failed refresh must not wipe the page and its results.
  if (item.isLoadingError)
    return (
      <Page>
        <ErrorNote error={item.error} onRetry={() => item.refetch()} />
      </Page>
    )

  return (
    <>
      <Backdrop item={item.data} />
      <Page>
        <TitleHeader item={item.data} episodes={episodes.data} />
        <div className="mt-6">
          <SettingsBanner />
        </div>
        <div className="mt-8">
          {!isSeries ? (
            <Menu
              key={item.data.Id}
              pool={[item.data]}
              isSeries={false}
              refetch={async () => {
                const fresh = await item.refetch()
                return fresh.isSuccess ? [fresh.data] : undefined
              }}
            />
          ) : episodes.isPending ? (
            <Skeleton className="h-96 rounded-2xl" />
          ) : episodes.isLoadingError ? (
            <ErrorNote error={episodes.error} onRetry={() => episodes.refetch()} />
          ) : episodes.data.length === 0 ? (
            <EmptyState>{t('episodes.none')}</EmptyState>
          ) : (
            <Menu
              key={item.data.Id}
              pool={episodes.data}
              isSeries
              refetch={async () => {
                const fresh = await episodes.refetch()
                return fresh.isSuccess ? fresh.data : undefined
              }}
            />
          )}
        </div>
      </Page>
    </>
  )
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="relative mx-auto max-w-7xl px-4 pt-6 pb-16 sm:px-6">{children}</div>
}

function Backdrop({ item }: { item: BaseItemDto }) {
  const { api } = useApi()
  if (!item.BackdropImageTags?.length) return null
  const src = imageUrl(api, item.Id!, 'Backdrop', { maxWidth: 1920, quality: 80, tag: item.BackdropImageTags[0] })
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-14 h-[78vh] max-h-[52rem] overflow-hidden">
      <img
        src={src}
        alt=""
        className="size-full object-cover object-top opacity-70 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-700"
      />
      {/* vignette: guarantees AA contrast for text whatever the image brightness */}
      <div className="absolute inset-0 bg-gradient-to-r from-background via-background/75 to-transparent" />
      <div className="absolute inset-0 bg-gradient-to-t from-background via-background/45 to-transparent" />
    </div>
  )
}

function TitleHeader({ item, episodes }: { item: BaseItemDto; episodes?: BaseItemDto[] }) {
  const { t, count } = useI18n()
  const { api } = useApi()
  const router = useRouter()
  const logo = item.ImageTags?.Logo ? imageUrl(api, item.Id!, 'Logo', { maxWidth: 640, tag: item.ImageTags.Logo }) : null
  const seasons = new Set(episodes?.map((e) => e.ParentIndexNumber)).size
  const meta = [
    item.ProductionYear,
    episodes?.length ? count('season', seasons) : null,
    episodes?.length ? count('episode', episodes.length) : null,
  ].filter(Boolean)

  return (
    <header>
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2 text-muted-foreground"
        onClick={() => (router.history.canGoBack() ? router.history.back() : void router.navigate({ to: '/' }))}
      >
        <ArrowLeft aria-hidden />
        {t('common.back')}
      </Button>
      <div className="mt-6 max-w-2xl">
        {logo ? (
          <h1>
            <img
              src={logo}
              alt={item.Name ?? ''}
              className="max-h-28 max-w-[min(26rem,80vw)] object-contain object-left drop-shadow-[0_2px_12px_rgb(0_0_0/0.5)]"
            />
          </h1>
        ) : (
          <h1 className="text-4xl font-semibold tracking-[-0.03em] text-balance sm:text-5xl">{item.Name}</h1>
        )}
        {meta.length > 0 && <p className="mt-3 text-sm text-muted-foreground tabular">{meta.join(' · ')}</p>}
      </div>
    </header>
  )
}

function streamOptions(item: BaseItemDto, type: 'Audio' | 'Subtitle', lang: Lang, t: (k: MessageKey) => string): TrackOption[] {
  const current = currentTracks(item)
  return streamsOf(item)
    .filter((s) => s.Type === type)
    .map((s) => {
      const d = describeStream(s, lang)
      const flags = [
        type === 'Subtitle' && isForced(s) && t('menu.forced'),
        type === 'Subtitle' && isSdh(s) && t('menu.sdh'),
        s.IsExternal && t('menu.external'),
        s.IsDefault && t('menu.default'),
      ].filter((f): f is string => !!f)
      return {
        value: s.Index!,
        label: d.label,
        detail: d.language,
        tech: d.tech,
        flags,
        current: (type === 'Audio' ? current.audio : current.subtitle) === s.Index,
      }
    })
}

function menuOptions(reference: BaseItemDto, isSeries: boolean, lang: Lang, t: (k: MessageKey) => string) {
  // One file has nothing to "leave as is": its current tracks are already the starting point.
  const keep: TrackOption[] = isSeries ? [{ value: KEEP, label: t('menu.keep'), detail: t('menu.keepHint') }] : []
  const off = { value: SUBTITLES_OFF, label: t('menu.off'), current: currentTracks(reference).subtitle === SUBTITLES_OFF }
  const audio = streamOptions(reference, 'Audio', lang, t)
  return {
    audioOptions: audio.length ? [...keep, ...audio] : [],
    subtitleOptions: [...keep, off, ...streamOptions(reference, 'Subtitle', lang, t)],
  }
}

function targetsFor(scope: Scope, reference: BaseItemDto, pool: BaseItemDto[]) {
  if (scope === 'episode') return [reference]
  return scope === 'season' ? pool.filter((e) => sameSeason(e, reference)) : pool
}

/** Picks a sensible first reference: the first regular episode that has streams. */
function defaultReference(pool: BaseItemDto[]) {
  return (pool.find((e) => (e.ParentIndexNumber ?? 1) > 0 && streamsOf(e).length) ?? pool[0]).Id!
}

function Menu({ pool, isSeries, refetch }: { pool: BaseItemDto[]; isSeries: boolean; refetch: () => Promise<BaseItemDto[] | undefined> }) {
  const { t, lang } = useI18n()
  const [refId, setRefId] = useState(() => defaultReference(pool))
  const reference = pool.find((e) => e.Id === refId) ?? pool[0]
  const [picked, setPicked] = useState<{ refId: string; audio: number | null; subtitle: number } | null>(null)
  const [scope, setScope] = useState<Scope>(isSeries ? 'season' : 'episode')
  const [keyword, setKeyword] = useState('')
  const batch = useBatchApply(refetch)

  // A new reference resets the cursor to what Jellyfin currently plays for it.
  const tracks = picked && picked.refId === reference.Id ? picked : { refId: reference.Id!, ...currentTracks(reference) }
  const { audioOptions, subtitleOptions } = menuOptions(reference, isSeries, lang, t)
  const audio = tracks.audio ?? audioOptions[0]?.value ?? null

  const plan = planFor({ reference, audio, subtitle: tracks.subtitle, keyword }, targetsFor(isSeries ? scope : 'episode', reference, pool))
  const running = batch.state.running

  useBlocker({
    disabled: !running,
    enableBeforeUnload: running,
    // An expired session goes to the sign-in screen without asking: the batch is over anyway.
    shouldBlockFn: ({ next }) => next.pathname !== '/login' && !window.confirm(t('menu.leave')),
  })

  function choose(next: { audio?: number; subtitle?: number }) {
    batch.reset()
    setPicked({ refId: reference.Id!, audio: next.audio ?? audio, subtitle: next.subtitle ?? tracks.subtitle })
  }

  function pickReference(id: string) {
    batch.reset()
    setRefId(id)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!running && plan.some((p) => p.status === 'apply')) void batch.run(plan)
  }

  function retry() {
    void batch.run(remainingEntries(plan, batch.state.results))
  }

  return (
    <div className={cn('grid gap-6', isSeries && 'lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]')}>
      <form
        onSubmit={submit}
        className="rounded-2xl border border-border bg-background/75 p-5 shadow-[0_24px_60px_-24px_rgb(0_0_0/0.6)] backdrop-blur-xl sm:p-7"
      >
        {isSeries && <ReferencePicker pool={pool} value={reference.Id!} onChange={pickReference} disabled={running} />}

        <div className="grid gap-8 sm:grid-cols-2">
          <TrackColumn
            name="audio"
            legend={t('menu.audio')}
            icon={<AudioLines className="size-4" aria-hidden />}
            options={audioOptions}
            value={audio}
            onChange={(v) => choose({ audio: v })}
            currentLabel={t('menu.current')}
            empty={t('menu.noTracks')}
            disabled={running}
          />
          <TrackColumn
            name="subtitle"
            legend={t('menu.subtitles')}
            icon={<Captions className="size-4" aria-hidden />}
            options={subtitleOptions}
            value={tracks.subtitle}
            onChange={(v) => choose({ subtitle: v })}
            currentLabel={t('menu.current')}
            empty={t('menu.noTracks')}
            disabled={running}
          />
        </div>

        {isSeries && (
          <div className="mt-8 border-t border-border pt-6">
            <ScopePicker
              pool={pool}
              reference={reference}
              scope={scope}
              onScope={(s) => {
                batch.reset()
                setScope(s)
              }}
              keyword={keyword}
              onKeyword={(k) => {
                batch.reset()
                setKeyword(k)
              }}
              disabled={batch.state.running}
            />
          </div>
        )}
        {/* On a phone the track lists are long: keep the button and the outcome within reach. */}
        <div
          className={cn(
            isSeries ? 'mt-6' : 'mt-8 border-t border-border pt-6',
            'max-lg:sticky max-lg:bottom-0 max-lg:-mx-5 max-lg:-mb-5 max-lg:rounded-b-2xl max-lg:border-t max-lg:border-border max-lg:bg-background max-lg:p-5 max-lg:sm:-mx-7 max-lg:sm:-mb-7 max-lg:sm:px-7',
          )}
          // The progress bar speaks for itself; announcing every episode would drown everything else.
          aria-live={running ? 'off' : 'polite'}
        >
          <BatchFooter
            state={batch.state}
            onCancel={batch.cancel}
            onRetry={retry}
            onUndo={() => void batch.undo()}
            plan={plan}
            isSeries={isSeries}
          />
        </div>
      </form>

      {isSeries && (
        <EpisodeList
          pool={pool}
          plan={plan}
          results={batch.state.results}
          referenceId={reference.Id!}
          onPickReference={pickReference}
          disabled={running}
        />
      )}
    </div>
  )
}

function ReferencePicker({
  pool,
  value,
  onChange,
  disabled,
}: {
  pool: BaseItemDto[]
  value: string
  onChange: (id: string) => void
  disabled: boolean
}) {
  const { t } = useI18n()
  return (
    <div className="mb-6 flex flex-col gap-1.5">
      <label htmlFor="reference" className="text-xs font-semibold tracking-[0.18em] text-muted-foreground uppercase">
        {t('menu.reference')}
      </label>
      <select
        id="reference"
        value={value}
        disabled={disabled}
        aria-describedby="reference-hint"
        onChange={(e) => onChange(e.target.value)}
        className="h-10 w-full rounded-lg border border-input bg-input/30 px-3 text-sm disabled:opacity-50"
      >
        {groupBySeason(pool).map(([season, eps]) => (
          <optgroup key={season} label={eps[0].SeasonName ?? `S${season}`}>
            {eps.map((e) => (
              <option key={e.Id} value={e.Id!}>
                {[episodeCode(e), e.Name].filter(Boolean).join(' · ')}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <p id="reference-hint" className="text-xs text-pretty text-muted-foreground">
        {t('menu.referenceHint')}
      </p>
    </div>
  )
}

function ScopePicker({
  pool,
  reference,
  scope,
  onScope,
  keyword,
  onKeyword,
  disabled,
}: {
  pool: BaseItemDto[]
  reference: BaseItemDto
  scope: Scope
  onScope: (s: Scope) => void
  keyword: string
  onKeyword: (k: string) => void
  disabled: boolean
}) {
  const { t } = useI18n()
  const season = reference.ParentIndexNumber
  const scopes: Array<{ id: Scope; label: string }> = [
    { id: 'episode', label: t('menu.scope.episode') },
    { id: 'season', label: season === 0 ? t('menu.scope.specials') : t('menu.scope.season', { n: season ?? '?' }) },
    { id: 'series', label: t('menu.scope.series') },
  ]
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-3 text-xs font-semibold tracking-[0.18em] text-muted-foreground uppercase">{t('menu.applyTo')}</legend>
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-foreground/[0.03] p-1">
        {scopes.map((s) => (
          <label
            key={s.id}
            className={cn(
              'flex cursor-pointer flex-col items-center justify-center rounded-lg px-2 py-2 text-center text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
              scope === s.id ? 'bg-secondary font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <input type="radio" name="scope" className="sr-only" checked={scope === s.id} onChange={() => onScope(s.id)} />
            <span className="leading-tight">{s.label}</span>
            <span className="text-xs text-muted-foreground tabular">{targetsFor(s.id, reference, pool).length}</span>
          </label>
        ))}
      </div>
      {scope !== 'episode' && (
        <details className="group mt-4 text-sm">
          <summary className="cursor-pointer text-muted-foreground select-none hover:text-foreground">{t('menu.keyword')}</summary>
          <Input
            value={keyword}
            onChange={(e) => onKeyword(e.target.value)}
            aria-label={t('menu.keyword')}
            placeholder={t('menu.keywordPlaceholder')}
            className="mt-2 h-9 max-w-xs"
          />
        </details>
      )}
    </fieldset>
  )
}

const SUMMARY = [
  ['applied', 'episodes.applied'],
  ['partial', 'episodes.partial'],
  ['unchanged', 'episodes.unchanged'],
  ['noMatch', 'episodes.noMatch'],
  ['skipped', 'episodes.skipped'],
  ['notKept', 'episodes.notKept'],
  ['failed', 'episodes.failed'],
  ['unverified', 'episodes.unverified'],
  ['notReached', 'episodes.notReached'],
] as const satisfies ReadonlyArray<readonly [ResultStatus, MessageKey]>

/** Apply button before a batch, progress during it, summary after it. */
function BatchFooter({
  state,
  onCancel,
  onRetry,
  onUndo,
  plan,
  isSeries,
}: {
  state: BatchState
  onCancel: () => void
  onRetry: () => void
  onUndo: () => void
  plan: PlanEntry[]
  isSeries: boolean
}) {
  if (state.running) return <BatchProgress done={state.done} total={state.total} onCancel={onCancel} />
  if (Object.keys(state.results).length > 0) return <BatchOutcome state={state} plan={plan} onRetry={onRetry} onUndo={onUndo} />
  return <BatchReady plan={plan} isSeries={isSeries} undone={state.undo === 'done'} />
}

function BatchProgress({ done, total, onCancel }: { done: number; total: number; onCancel: () => void }) {
  const { t } = useI18n()
  const label = t('menu.progress', { done, total })
  return (
    <div className="flex items-center gap-4">
      <div className="flex-1">
        <p className="mb-2 text-sm tabular">{label}</p>
        <Progress aria-label={label} value={total ? (done / total) * 100 : 0} className="h-1.5" />
      </div>
      <Button type="button" variant="outline" onClick={onCancel}>
        <X aria-hidden />
        {t('menu.cancel')}
      </Button>
    </div>
  )
}

function BatchOutcome({ state, plan, onRetry, onUndo }: { state: BatchState; plan: PlanEntry[]; onRetry: () => void; onUndo: () => void }) {
  const { t, count } = useI18n()
  const { stopped, results, undo, written } = state
  const outcomes = Object.values(results)
  const left = undo ? 0 : remainingEntries(plan, results).length
  const summary = SUMMARY.flatMap(([status, label]) => {
    const n = outcomes.filter((o) => o === status).length
    return n ? [t('menu.count', { label: t(label), n })] : []
  })
  return (
    <div className="space-y-3 text-sm">
      <p className="tabular">{undo ? t('menu.undoIncomplete', { episodes: count('episode', outcomes.length) }) : summary.join(' · ')}</p>
      {stopped && stopped !== 'auth' && (
        <p className="text-warning">{[t(`menu.stopped.${stopped}`), !undo && t('menu.stopped.kept')].filter(Boolean).join(' ')}</p>
      )}
      {!undo && left === 0 && <p className="text-xs text-pretty text-muted-foreground">{t('settings.previousItem')}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {written.length > 0 && (
          <Button type="button" variant="outline" onClick={onUndo}>
            <Undo2 aria-hidden />
            {t('menu.undo')}
          </Button>
        )}
        {left > 0 && (
          <Button type="button" onClick={onRetry}>
            <RotateCcw aria-hidden />
            {t('menu.retry', { n: left })}
          </Button>
        )}
      </div>
    </div>
  )
}

const needsCheck = (p: PlanEntry) => p.status === 'noRuntime' || p.audioMissing || p.subtitleMissing || p.versionsDiffer

function BatchReady({ plan, isSeries, undone }: { plan: PlanEntry[]; isSeries: boolean; undone: boolean }) {
  const { t, count } = useI18n()
  const toApply = plan.filter((p) => p.status === 'apply').length
  const toCheck = plan.filter(needsCheck)
  let hint: string | null = toApply === 0 ? t('menu.nothingToDo') : null
  // A movie has no episode list to explain itself in.
  if (toCheck.length > 0 && isSeries) hint = t('menu.toCheck', { episodes: count('episode', toCheck.length) })
  else if (toCheck.length > 0) hint = t(toCheck[0].status === 'noRuntime' ? 'menu.noRuntime' : 'episodes.versions')
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1 text-sm text-muted-foreground tabular">
        {undone && <p className="text-success">{t('menu.undone')}</p>}
        {hint && <p>{hint}</p>}
      </div>
      <Button type="submit" size="lg" className="h-11 px-6 text-base" disabled={toApply === 0}>
        {toApply > 1 ? t('menu.applyN', { n: toApply }) : t('menu.apply')}
      </Button>
    </div>
  )
}

function TitleSkeleton() {
  return (
    <Page>
      <Skeleton className="h-8 w-24" />
      <Skeleton className="mt-6 h-12 w-80" />
      <Skeleton className="mt-10 h-96 rounded-2xl" />
    </Page>
  )
}
