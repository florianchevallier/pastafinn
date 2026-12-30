import { type APIRequestContext, expect, type Page, test } from '@playwright/test'

const JELLYFIN = 'http://localhost:8199'
const AUTH = 'MediaBrowser Client="e2e", Device="cli", DeviceId="e2e-check", Version="1"'
/** Halfway through a 10 s clip, in ticks (100 ns). */
const HALFWAY = 50_000_000

async function login(request: APIRequestContext) {
  const res = await request.post(`${JELLYFIN}/Users/AuthenticateByName`, {
    headers: { Authorization: AUTH },
    data: { Username: 'e2e', Pw: 'e2e' },
  })
  expect(res.ok()).toBe(true)
  const { AccessToken, User } = await res.json()
  return { headers: { Authorization: `${AUTH}, Token="${AccessToken}"` }, userId: User.Id as string }
}

/** The episodes of a series as Jellyfin sees them for the test user, sorted S01E01 → S01E03. */
async function episodes(request: APIRequestContext, series = 'Test Show') {
  const { headers, userId } = await login(request)
  const res = await request.get(
    `${JELLYFIN}/Items?userId=${userId}&IncludeItemTypes=Episode&Recursive=true&SortBy=IndexNumber&Fields=MediaSources`,
    { headers },
  )
  const sessions = await (await request.get(`${JELLYFIN}/Sessions`, { headers })).json()
  const { Items } = (await res.json()) as { Items: Episode[] }
  return { items: Items.filter((ep) => ep.SeriesName === series), sessions }
}

interface Episode {
  Id: string
  SeriesName: string
  UserData: Record<string, unknown>
  MediaSources: Array<{ Id: string; DefaultAudioStreamIndex: number; DefaultSubtitleStreamIndex?: number }>
}

/** [audio, subtitle] each episode starts with, -1 for subtitles off. */
const tracks = (items: Episode[]) => items.map(({ MediaSources: [s] }) => [s.DefaultAudioStreamIndex, s.DefaultSubtitleStreamIndex ?? -1])

/** Puts a series in a known state, the way a player would, so that no test depends on the one before. */
async function startWith(request: APIRequestContext, series: string, wanted: number[][]) {
  // In this order: a new sign-in on the same device revokes the previous token.
  const { items } = await episodes(request, series)
  const { headers } = await login(request)
  for (const [i, [AudioStreamIndex, SubtitleStreamIndex]] of wanted.entries()) {
    const { Id, UserData, MediaSources } = items[i]
    const body = {
      ItemId: Id,
      MediaSourceId: MediaSources[0].Id,
      PositionTicks: UserData.PlaybackPositionTicks,
      AudioStreamIndex,
      SubtitleStreamIndex,
    }
    const written = await request.post(`${JELLYFIN}/Sessions/Playing/Progress`, { headers, data: { ...body, IsPaused: true } })
    expect(written.ok()).toBe(true)
    await request.post(`${JELLYFIN}/Sessions/Playing/Stopped`, { headers, data: body })
  }
  expect(tracks((await episodes(request, series)).items).slice(0, wanted.length)).toEqual(wanted)
}

const ENGLISH = [
  [1, -1],
  [1, -1],
  [1, -1],
]
const FRENCH = [
  [2, 4],
  [2, 4],
  [2, 4],
]
/** English with subtitles off, except S01E02: in Japanese only, with its French subtitles on. */
const MIXED = [
  [1, -1],
  [1, 2],
  [2, -1],
]

async function signIn(page: Page, user = 'e2e') {
  await page.getByLabel('Server address').fill('localhost:8199')
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.getByLabel('Username').fill(user)
  await page.getByRole('textbox', { name: 'Password' }).fill('e2e')
  await page.getByRole('button', { name: 'Sign in' }).click()
}

async function openSeries(page: Page, name: string) {
  await page.getByRole('searchbox', { name: 'Search a series or a movie' }).fill(name.toLowerCase())
  await page.getByRole('link', { name: new RegExp(name) }).click()
  await page.getByText('Whole series').click()
}

const audioMenu = (page: Page) => page.getByRole('group', { name: 'Audio' })
const subtitleMenu = (page: Page) => page.getByRole('group', { name: 'Subtitles' })

/** Plays S01E02 halfway from another client, so it has a resume point the app must not touch. */
async function watchHalfOf(request: APIRequestContext, itemId: string) {
  const { headers } = await login(request)
  const body = { ItemId: itemId, PositionTicks: HALFWAY, IsPaused: true }
  await request.post(`${JELLYFIN}/Sessions/Playing/Progress`, { headers, data: body })
  await request.post(`${JELLYFIN}/Sessions/Playing/Stopped`, { headers, data: body })
}

test('sets French audio and full French subtitles for a whole series without touching watched state', async ({ page, request }) => {
  await page.goto('/')
  await signIn(page)
  await openSeries(page, 'Test Show')
  const audio = audioMenu(page)
  const subtitles = subtitleMenu(page)
  // Starting point: Jellyfin plays the default English track, subtitles off.
  await expect(audio.getByRole('radio', { name: /^English/ })).toBeChecked()
  await expect(subtitles.getByRole('radio', { name: /^Off/ })).toBeChecked()

  // Someone watches half of S01E02 on another device while the page is open:
  // the page's copy of its resume point is now stale and must not be written back.
  await watchHalfOf(request, (await episodes(request)).items[1].Id)
  const before = await episodes(request)
  const watchState = (list: Episode[]) => list.map((ep) => [ep.UserData.Played, ep.UserData.PlayCount, ep.UserData.PlaybackPositionTicks])
  expect(before.items[1].UserData.PlaybackPositionTicks).toBe(HALFWAY)

  await audio.getByText('Français', { exact: true }).click()
  await subtitles.getByText('Français complet').click()
  await page.getByRole('button', { name: 'Apply to 3 episodes' }).click()

  await expect(page.getByText('Applied: 3', { exact: true })).toBeVisible()

  const { items, sessions } = await episodes(request)
  expect(tracks(items)).toEqual(FRENCH)
  // Watched state, play count and resume points are exactly as before, including the half-watched episode.
  expect(watchState(items)).toEqual(watchState(before.items))
  // The final stop cleared our "now playing" entry.
  expect(sessions.filter((s: { NowPlayingItem?: unknown }) => s.NowPlayingItem)).toHaveLength(0)

  // Back on the page, the menu now starts from the remembered tracks and has nothing left to do.
  await page.reload()
  await expect(audio.getByRole('radio', { name: /^Français/ })).toBeChecked()
  await expect(subtitles.getByRole('radio', { name: /^Français complet/ })).toBeChecked()
  await expect(page.getByRole('button', { name: /^Apply/ })).toBeDisabled()
})

test('leaves alone what it cannot match, says so, and undoes the rest', async ({ page, request }) => {
  await startWith(request, 'Mixed Show', MIXED)
  await page.goto('/')
  await signIn(page)
  await openSeries(page, 'Mixed Show')

  await audioMenu(page).getByText('French', { exact: true }).click()
  await expect(page.getByText('1 episode to check in the list')).toBeVisible()
  await page.getByRole('button', { name: 'To check (1)' }).click()
  await expect(page.getByText('No matching track here: nothing changes')).toBeVisible()
  await expect(page.getByText('S01E03', { exact: true })).toBeHidden()

  await page.getByRole('button', { name: 'Apply to 2 episodes' }).click()
  await expect(page.getByText('Applied: 2 · No match: 1')).toBeVisible()
  expect(tracks((await episodes(request, 'Mixed Show')).items)).toEqual([
    [2, -1],
    [1, 2],
    [1, -1],
  ])

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('Previous tracks are back.')).toBeVisible()
  expect(tracks((await episodes(request, 'Mixed Show')).items)).toEqual(MIXED)

  // Subtitles only: every episode keeps its own audio, and the "Forced" track of S01E03 is not taken for the full one.
  await audioMenu(page).getByText('Leave as is').click()
  await subtitleMenu(page).getByText('French', { exact: true }).click()
  await page.getByRole('button', { name: 'Apply to 2 episodes' }).click()
  await expect(page.getByText('Applied: 2 · Already set: 1')).toBeVisible()
  expect(tracks((await episodes(request, 'Mixed Show')).items)).toEqual([
    [1, 4],
    [1, 2],
    [2, 4],
  ])
})

test('stops when the server is lost, then finishes the rest', async ({ page, request }) => {
  await startWith(request, 'Test Show', FRENCH)
  await page.goto('/')
  await signIn(page)
  await openSeries(page, 'Test Show')

  let writes = 0
  let offline = true
  await page.route('**/Sessions/Playing/Progress', (route) => (offline && ++writes > 1 ? route.abort() : route.continue()))
  await audioMenu(page).getByText('English', { exact: true }).click()
  await subtitleMenu(page).getByText('Off', { exact: true }).click()
  await page.getByRole('button', { name: 'Apply to 3 episodes' }).click()
  await expect(page.getByText('Failed: 1 · Not verified: 1 · Not done: 1')).toBeVisible()
  await expect(page.getByText(/Lost the connection to the server/)).toBeVisible()

  offline = false
  await page.getByRole('button', { name: 'Finish (3 left)' }).click()
  await expect(page.getByText('Applied: 3', { exact: true })).toBeVisible()
  expect(tracks((await episodes(request)).items)).toEqual(ENGLISH)
})

test('asks before leaving a running batch, and stops it when leaving', async ({ page, request }) => {
  await startWith(request, 'Test Show', ENGLISH)
  await page.goto('/')
  await signIn(page)
  await openSeries(page, 'Test Show')

  // Hold the first write until the page has been left.
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/Sessions/Playing/Progress', async (route) => {
    await held
    await route.continue()
  })
  await audioMenu(page).getByText('Français', { exact: true }).click()
  await page.getByRole('button', { name: 'Apply to 3 episodes' }).click()
  await expect(page.getByRole('combobox', { name: 'Reference episode' })).toBeDisabled()

  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('link', { name: 'PastaFinn' }).click()
  await expect(page.getByText('In progress: 0 / 3')).toBeVisible()

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('link', { name: 'PastaFinn' }).click()
  await expect(page.getByRole('heading', { name: 'Libraries' })).toBeVisible()
  const stopped = page.waitForResponse('**/Sessions/Playing/Stopped')
  release()
  await stopped
  expect(tracks((await episodes(request)).items).map(([audio]) => audio)).toEqual([2, 1, 1])
})

test('comes back to the same page after an expired session', async ({ page, request }) => {
  await startWith(request, 'Mixed Show', MIXED)
  await page.goto('/')
  await signIn(page)
  await openSeries(page, 'Mixed Show')
  const { url, token } = await page.evaluate(() => ({
    url: location.href,
    token: JSON.parse(localStorage.getItem('pastafinn.session') ?? '').accessToken as string,
  }))
  await request.post(`${JELLYFIN}/Sessions/Logout`, { headers: { Authorization: `${AUTH}, Token="${token}"` } })

  await subtitleMenu(page).getByText('English', { exact: true }).click()
  await page.getByRole('button', { name: /^Apply/ }).click()
  await expect(page.getByText('Your session has expired. Sign in again.')).toBeVisible()
  await signIn(page)
  await expect(page.getByRole('heading', { name: 'Mixed Show' })).toBeVisible()
  expect(page.url()).toBe(url)
})

test('never shows one account the tracks of another', async ({ page, request }) => {
  await startWith(request, 'Mixed Show', [[1, 4]])
  const { headers } = await login(request)
  await request.post(`${JELLYFIN}/Users/New`, { headers, data: { Name: 'other', Password: 'e2e' } })
  await page.goto('/')
  await signIn(page)
  await openSeries(page, 'Mixed Show')
  await expect(subtitleMenu(page).getByRole('radio', { name: /^French/ })).toBeChecked()

  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, 'other')
  await openSeries(page, 'Mixed Show')
  await expect(subtitleMenu(page).getByRole('radio', { name: /^Off/ })).toBeChecked()
})

test('goes straight to the sign-in form of a configured server', async ({ page }) => {
  await page.route('**/config.json', (route) => route.fulfill({ json: { jellyfinUrl: JELLYFIN } }))
  await page.goto('/')
  await page.getByLabel('Username').fill('e2e')
  await expect(page.getByRole('button', { name: 'Change server' })).toBeHidden()
  await page.getByRole('textbox', { name: 'Password' }).fill('e2e')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'Libraries' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByLabel('Username')).toBeVisible()
})

test('falls back to the address form when the configured server does not answer', async ({ page }) => {
  await page.route('**/config.json', (route) => route.fulfill({ json: { jellyfinUrl: 'http://localhost:9' } }))
  await page.goto('/')
  await expect(page.getByText('No Jellyfin server answered at this address.')).toBeVisible()
  await expect(page.getByLabel('Server address')).toHaveValue('http://localhost:9')
})
