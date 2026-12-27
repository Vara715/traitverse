import { expect, test as base } from '@playwright/test'
import type { Page } from '@playwright/test'
import { button, canvas, test } from './offline'

test.setTimeout(180_000)

const SYNTHETIC_TRAIT_A = JSON.stringify({
  id: 'steady_focus_test',
  name: 'Steady Focus Test',
  description: 'Fictional custom trait for offline gallery import testing.',
  color: '#0d9488',
  modifiers: [
    { dimension: 'planning', value: 0.4 },
    { dimension: 'selfControl', value: -0.4 },
  ],
})

const SYNTHETIC_TRAIT_B = JSON.stringify({
  id: 'bold_pace_test',
  name: 'Bold Pace Test',
  description: 'Second fictional custom trait verifying multi-import accumulation.',
  color: '#d97706',
  modifiers: [
    { dimension: 'riskTolerance', value: 0.5 },
    { dimension: 'cooperation', value: -0.5 },
  ],
})

function hasValidVideoMagic(bytes: Buffer): { ok: boolean; container: 'webm' | 'mp4' | 'unknown' } {
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { ok: true, container: 'webm' }
  }
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { ok: true, container: 'mp4' }
  }
  return { ok: false, container: 'unknown' }
}

async function publishTraitInGallery(page: Page, title: string, payloadJson: string) {
  await button(page, 'Publish Map or Trait').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Content type').selectOption('trait')
  await dialog.getByLabel(/Title/).fill(title)
  await dialog.locator('textarea').last().fill(payloadJson)
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Save to Local Gallery' }).click()
  await expect(dialog).toHaveCount(0)
}

test('all seven modes, advanced long-duration rules and Mode standings work offline', async ({ offlinePlayer: page }) => {
  const choices = page.getByRole('radiogroup', { name: 'Scenario choices' })
  await expect(choices.getByRole('radio')).toHaveCount(10)
  for (const label of [
    'Tri-Lane Obstacle Course',
    'Cooperative Gate Arena',
    'Labyrinth Key & Timed Gate',
    'Resource-Management Survival',
    'Resource Competition Arena',
    'Long-Term Progression Circuit',
    'Custom Sandbox Arena',
    'Clue & Key Vault',
    'Tri-Lane Endurance',
    'Balanced Preset Lab',
  ]) {
    await expect(choices.getByRole('radio', { name: new RegExp(label) }).first()).toBeVisible()
  }

  const rules = page.locator('[data-testid="setup-rules-panel"]')
  await rules.locator('summary').click()
  await rules.getByLabel('Setup long-duration bounds').check()
  await rules.getByLabel('Setup checkpoint interval').fill('120')
  await rules.getByLabel('Setup max recorded events').fill('512')

  await choices.getByRole('radio', { name: /Custom Sandbox/i }).click()
  await expect(page.getByText(/Unlimited-run policy:/)).toBeVisible()
  await page.getByLabel('Start playing immediately').uncheck()
  await button(page, 'Quick Start').click()
  await expect(canvas(page)).toBeVisible()
  await button(page, 'Step +1').click()
  await expect(page.getByRole('region', { name: 'Simulation playback controls' })).toContainText('1 / ∞')
  await expect(page.locator('details summary').filter({ hasText: /^Mode standings · / })).toBeVisible()
  await button(page, 'Stop Run').click()
  await expect(page.getByText(/Incomplete run: 0\/6 finished, 6 DNF/)).toBeVisible()
})

test('procedural creation, local AI creation, gallery draft banner, consent gate and secret block work offline', async ({ offlinePlayer: page }) => {
  await button(page, 'Create').click()

  // 1. Procedural generator preview -> play
  const procForm = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Procedural generator' }) })
  await procForm.getByLabel('Template').selectOption('gauntlet')
  await procForm.getByLabel('Seed', { exact: true }).fill('42')
  await procForm.getByLabel('Participants').fill('6')
  await procForm.getByRole('button', { name: 'Generate preview' }).click()
  const preview = page.getByRole('region', { name: 'Course preview' })
  await expect(preview.getByLabel('Course layout')).toBeVisible()
  await preview.getByRole('button', { name: 'Play preview' }).click()
  await expect(canvas(page)).toBeVisible()
  await button(page, 'Stop Run').click()
  await button(page, 'Setup').click()

  // 2. Local AI template -> confirm -> gallery draft banner -> clear draft
  await button(page, 'Create').click()
  const aiPanel = page.getByRole('region', { name: 'Optional natural-language creation assistant' })
  await expect(aiPanel.getByText('Local-only', { exact: true })).toBeVisible()
  await aiPanel.getByRole('button', { name: 'Generate Local Template' }).click()
  const generatedPreview = aiPanel.locator('[aria-label="Generated content preview"]')
  await expect(generatedPreview).toContainText('local-template')
  await generatedPreview.getByRole('button', { name: 'Confirm & Apply' }).click()
  await expect(page.getByRole('region', { name: 'Course preview' }).getByLabel('Course layout')).toBeVisible()
  await page.getByRole('button', { name: 'Prepare gallery draft' }).click()
  await expect(page.getByText(/Draft ready for publishing:/)).toBeVisible()
  await button(page, 'Clear draft').click()
  await expect(page.getByText(/Draft ready for publishing:/)).toHaveCount(0)

  // 3. Opt-in AI consent dialog blocks synthetic credential patterns before transmission
  await button(page, 'Create').click()
  await aiPanel.getByLabel(/Enable opt-in external generation/).check()
  await aiPanel.getByLabel('Proxy URL (HTTPS or loopback HTTP)').fill('http://127.0.0.1:8787/v1/generate')
  await aiPanel.getByLabel('Secret Reference ID (not an API key)').fill('default')
  const syntheticKey = 'sk-' + 'proj-' + '0'.repeat(32)
  await aiPanel.getByLabel(/Description for the external provider/).fill(`Do not send ${syntheticKey}`)
  await aiPanel.getByRole('button', { name: 'Review before sending' }).click()
  const consentDialog = page.getByRole('dialog', { name: 'Confirm content transmission' })
  await expect(consentDialog.getByRole('alert')).toContainText('Possible credentials were detected')
  await expect(consentDialog.getByRole('button', { name: 'Approve & Transmit' })).toBeDisabled()
  await consentDialog.getByRole('button', { name: 'Decline' }).click()

  // Clean prompt enables approval button; decline sends zero requests.
  await aiPanel.getByLabel(/Description for the external provider/).fill('Simple three-lane fictional course')
  await aiPanel.getByRole('button', { name: 'Review before sending' }).click()
  await expect(consentDialog.getByRole('button', { name: 'Approve & Transmit' })).toBeEnabled()
  await consentDialog.getByRole('button', { name: 'Decline' }).click()

  // 4. Editor advanced rules panel launches Test Play cleanly
  await button(page, 'Editor').click()
  const editorRules = page.locator('[data-testid="editor-rules-panel"]')
  await editorRules.locator('summary').click()
  await expect(editorRules.getByLabel('Primary objective mode')).toBeVisible()
  await expect(editorRules.getByLabel('Tie policy')).toBeVisible()
  await expect(editorRules.getByLabel('Unlimited run')).toBeVisible()
  await button(page, 'Test Play').click()
  await expect(canvas(page)).toBeVisible()
  await button(page, 'Stop Run').click()
})

test('gallery accumulates imported traits, gates moderation role and logs moderation actions offline', async ({ offlinePlayer: page }) => {
  await button(page, 'Gallery').click()
  await expect(page.getByText('Local-only fallback')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Gallery sections' }).getByRole('button', { name: 'Moderation' })).toHaveCount(0)

  await publishTraitInGallery(page, 'Steady Focus Test', SYNTHETIC_TRAIT_A)
  await button(page, 'Import Trait').click()
  await expect(page.getByRole('status').filter({ hasText: 'Steady Focus Test is available in the setup trait editor.' })).toBeVisible()
  await expect(page.getByText('1 custom · 8 total')).toBeVisible()

  await button(page, 'Gallery').click()
  await publishTraitInGallery(page, 'Bold Pace Test', SYNTHETIC_TRAIT_B)
  await button(page, 'Import Trait').click()
  await expect(page.getByRole('status').filter({ hasText: 'Bold Pace Test is available in the setup trait editor.' })).toBeVisible()
  await expect(page.getByText('2 custom · 9 total')).toBeVisible()

  await button(page, 'Gallery').click()
  const cardA = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Steady Focus Test', exact: true }) })
  await cardA.getByRole('button', { name: 'Report' }).click()
  const reportDialog = page.getByRole('dialog')
  await reportDialog.getByRole('button', { name: 'Submit Report' }).click()
  await expect(reportDialog).toHaveCount(0)

  await page.getByRole('navigation', { name: 'Gallery sections' }).getByRole('button', { name: 'Service & Offline' }).click()
  await page.getByLabel(/Session role/).selectOption('moderator')
  await page.getByRole('navigation', { name: 'Gallery sections' }).getByRole('button', { name: 'Moderation' }).click()
  await expect(page.getByRole('heading', { name: 'Moderation queue' })).toBeVisible()
  await expect(page.getByText(/steady_focus_test|ltrt_/).first()).toBeVisible()
  await button(page, 'Hide Item').click()
  await expect(page.getByText(/Recent audit log/)).toBeVisible()
  await expect(page.locator('section').filter({ has: page.getByRole('heading', { name: 'Recent audit log' }) })).toContainText('hide')
})

test('settings trains and selects a session tabular Q-policy and resets to heuristic offline', async ({ offlinePlayer: page }) => {
  await button(page, 'Settings').click()
  await expect(page.getByRole('heading', { name: 'Decision policy' })).toBeVisible()
  await expect(page.getByText('Heuristic utility 1.0.0 (default)')).toBeVisible()
  await button(page, 'Train and select sample Q-policy').click()
  await expect(page.getByRole('status').filter({ hasText: /^Tabular Q-learning / })).toBeVisible({ timeout: 60_000 })
  await button(page, 'Setup & Demo').click()
  await expect(page.getByText(/New runs use Q-policy /)).toBeVisible()
  await button(page, 'Settings').click()
  await button(page, 'Use heuristic').click()
  await expect(page.getByText('Heuristic utility 1.0.0 (default)')).toBeVisible()
})

test('captures and verifies a representative exported video in Chromium offline', async ({ offlinePlayer: page }, testInfo) => {
  await button(page, 'Quick Start').click()
  await expect(canvas(page)).toBeVisible()
  await button(page, 'Capture').click()
  const panel = page.getByRole('region', { name: 'Presentation layouts and local video capture' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Start Recording' })).toBeEnabled({ timeout: 15_000 })
  await panel.getByRole('button', { name: 'Cinematic 16:9' }).click()
  await panel.getByLabel('Preferred video format').selectOption('webm')
  await panel.getByRole('button', { name: 'Start Recording' }).click()
  await expect(panel.getByRole('status').filter({ hasText: /^REC 00:0[1-9]/ })).toBeVisible({ timeout: 15_000 })
  await panel.getByRole('button', { name: 'Stop & Prepare Export' }).click()
  await expect(panel.getByText('Video ready for local export')).toBeVisible({ timeout: 30_000 })

  const previewVideo = panel.locator('video[aria-label="Exported video preview"]')
  await expect(previewVideo).toBeVisible()
  const decoded = await previewVideo.evaluate(async (video: HTMLVideoElement) => {
    if (video.readyState < 2) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Video preview metadata timeout')), 10_000)
        video.addEventListener('loadeddata', () => { clearTimeout(timer); resolve() }, { once: true })
        video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Video preview decode error')) }, { once: true })
      })
    }
    return {
      readyState: video.readyState,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      duration: video.duration,
    }
  })
  expect(decoded.readyState).toBeGreaterThanOrEqual(2)
  expect(decoded.videoWidth).toBe(1280)
  expect(decoded.videoHeight).toBe(720)

  const pendingDownload = page.waitForEvent('download')
  await panel.getByRole('button', { name: 'Download Video' }).click()
  const download = await pendingDownload
  const filename = download.suggestedFilename()
  expect(filename).toMatch(/\.(webm|mp4)$/i)
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  const bytes = Buffer.concat(chunks)
  expect(bytes.length).toBeGreaterThan(256)
  const magic = hasValidVideoMagic(bytes)
  expect(magic.ok, `Expected valid WebM/MP4 header for ${filename}`).toBe(true)

  await testInfo.attach('representative-export-video', {
    body: bytes,
    contentType: magic.container === 'mp4' ? 'video/mp4' : 'video/webm',
  })
  await testInfo.attach('representative-export-report.json', {
    body: JSON.stringify({ filename, byteSize: bytes.length, container: magic.container, decoded }, null, 2),
    contentType: 'application/json',
  })
})

base('desktop offline launch locks remote gallery URL and unsupported capture keeps play working', async ({ context, page, baseURL }) => {
  const problems: string[] = []
  const origin = new URL(baseURL!).origin
  page.on('pageerror', error => problems.push(error.message))
  context.on('request', request => {
    const url = new URL(request.url())
    if (/^https?:$/.test(url.protocol) && url.origin !== origin) problems.push('External request to ' + url.origin)
  })
  await context.routeWebSocket(/.*/, socket => {
    problems.push('Unexpected WebSocket')
    return socket.close()
  })
  await page.addInitScript(() => {
    Object.defineProperty(window, '__TRAITVERSE_DESKTOP__', {
      value: true,
      writable: false,
      configurable: false,
    })
    Object.defineProperty(window, 'MediaRecorder', {
      value: undefined,
      writable: true,
      configurable: true,
    })
  })
  await page.goto('/')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30_000 })
  await context.setOffline(true)
  expect((await page.reload())?.fromServiceWorker()).toBe(true)

  await button(page, 'Settings').click()
  await expect(page.getByText('Desktop · local downloads only')).toBeVisible()
  await expect(page.getByText('Desktop secret store unavailable')).toBeVisible()

  await button(page, 'Gallery').click()
  await expect(page.getByText('Local-only fallback')).toBeVisible()
  await page.getByRole('navigation', { name: 'Gallery sections' }).getByRole('button', { name: 'Service & Offline' }).click()
  await expect(page.getByLabel(/Service endpoint URL/)).toHaveValue('')

  await button(page, 'Setup & Demo').click()
  await page.getByLabel('Start playing immediately').uncheck()
  await button(page, 'Quick Start').click()
  await expect(canvas(page)).toBeVisible()
  await button(page, 'Capture').click()
  await expect(page.getByRole('alert').filter({ hasText: 'Local video recording is unavailable in this browser' })).toBeVisible()
  await button(page, 'Step +1').click()
  await expect(page.getByRole('region', { name: 'Simulation playback controls' })).toContainText('1 / 1800')
  await button(page, 'Stop Run').click()
  await expect(page.getByText(/Incomplete run: 0\/6 finished, 6 DNF/)).toBeVisible()
  expect(problems).toEqual([])
})

test('saved ui-settings survive v2 offline reload without clobbering legacy profile', async ({ offlinePlayer: page }) => {
  await page.getByRole('button', { name: 'Focused' }).click()
  await expect(page.getByRole('status')).toHaveText('Saved locally')
  await page.getByRole('checkbox', { name: 'Reduced motion' }).check()
  await expect((await page.reload())?.fromServiceWorker()).toBe(true)
  await button(page, 'Play Simulation').click()
  await expect(page.getByRole('heading', { name: 'Focused trait weights' })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Reduced motion' })).toBeChecked()
})
