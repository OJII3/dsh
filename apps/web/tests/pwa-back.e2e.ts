/** An installed PWA maps back navigation to Escape and keeps the app open when a dialog consumes it. */
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { openSettings } from './support.ts'

it('closes the foreground dialog instead of leaving the installed app', async () => {
  const scaffold = await launchWebScaffold({ developerTools: false })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1200, height: 800 } })
  onTestFinished(() => context.close())
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
  })
  const page = await context.newPage()
  const tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  await openSettings(page, 'en')
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
  await dialog.waitFor({ timeout: 10_000 })
  const appUrl = page.url()
  await page.evaluate(() => { history.back() })
  await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
  expect(page.url()).toBe(appUrl)
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
}, 120_000)
