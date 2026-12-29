import { getUserApi } from '@jellyfin/sdk/lib/utils/api/user-api'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2, TriangleAlert } from 'lucide-react'
import { ErrorNote } from '@/components/States'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'
import { getSession, useApi } from '@/lib/jellyfin'
import { useCurrentUser } from '@/lib/queries'

/** Warns when the account's settings would make Jellyfin ignore remembered tracks, and fixes them. */
export function SettingsBanner() {
  const { t } = useI18n()
  const { api, session } = useApi()
  const queryClient = useQueryClient()
  const me = useCurrentUser()
  const config = me.data?.Configuration

  const fix = useMutation({
    mutationFn: async () => {
      const users = getUserApi(api)
      const { data } = await users.getCurrentUser()
      if (session !== getSession()) return
      const fresh = data.Configuration
      if (!fresh) throw new Error(t('settings.checkFailed'))
      const changes = {
        ...(fresh.RememberAudioSelections === false && { RememberAudioSelections: true }),
        ...(fresh.RememberSubtitleSelections === false && { RememberSubtitleSelections: true }),
        ...(fresh.SubtitleMode === 'None' && { SubtitleMode: 'Default' as const }),
      }
      if (Object.keys(changes).length) {
        await users.updateUserConfiguration({ userId: session.userId, userConfiguration: { ...fresh, ...changes } })
      }
      if (session !== getSession()) return
      await Promise.all(['me', 'episodes', 'item'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })))
    },
  })

  if (me.isPending) return null
  const checkError = (me.isError || !config) && <ErrorNote error={new Error(t('settings.checkFailed'))} onRetry={() => me.refetch()} />
  if (!config) return checkError
  const forgets = config.RememberAudioSelections === false || config.RememberSubtitleSelections === false
  const subsOff = config.SubtitleMode === 'None'
  if (!forgets && !subsOff) return checkError

  return (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-xl border border-warning/35 bg-warning/10 p-4 text-sm sm:flex-row sm:items-center"
    >
      <TriangleAlert className="size-5 shrink-0 text-warning" aria-hidden />
      <div className="flex-1 space-y-1">
        {forgets && <p>{t('settings.remember')}</p>}
        {subsOff && <p>{t('settings.subtitleModeNone')}</p>}
        {checkError}
        {fix.isError && <ErrorNote error={fix.error} />}
      </div>
      <Button variant="outline" onClick={() => fix.mutate()} disabled={fix.isPending}>
        {fix.isPending && <Loader2 className="animate-spin" aria-hidden />}
        {t('settings.fix')}
      </Button>
    </div>
  )
}
