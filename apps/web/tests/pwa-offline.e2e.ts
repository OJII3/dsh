/** The installed Web shell keeps its offline page, caches only content-hashed assets, and exposes the install action. */
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { openSettings } from './support.ts'

it('serves the offline page and caches only static assets', async () => {
  const scaffold = await launchWebScaffold({ developerTools: false })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1200, height: 800 } })
  onTestFinished(() => context.close())
  const page = await context.newPage()
  const tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  const base = new URL('./', page.url()).href
  const worker = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    if (navigator.serviceWorker.controller === null) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => { resolve() }, { once: true })
      })
    }
    return {
      scriptURL: registration.active?.scriptURL,
      scope: registration.scope,
    }
  })
  expect(worker).toEqual({ scriptURL: `${base}sw.js`, scope: base })

  // The first visit loaded assets before the worker controlled the page; a
  // reload routes the shell assets through the worker so they enter its cache.
  await page.reload({ waitUntil: 'load' })
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  const cached = await page.evaluate(async () => {
    const names = await caches.keys()
    const name = names.find(key => key.startsWith('dsh-web-shell-'))
    if (name === undefined) return { names, paths: [] }
    const cache = await caches.open(name)
    return {
      names,
      paths: (await cache.keys()).map(request => new URL(request.url).pathname),
    }
  })
  expect(cached.names.some(name => name.startsWith('dsh-web-shell-'))).toBe(true)
  expect(cached.paths).toContain('/offline.html')
  expect(cached.paths.some(path => path.startsWith('/assets/'))).toBe(true)
  expect(cached.paths.every(path => path === '/offline.html' || path.startsWith('/assets/'))).toBe(true)

  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: "Can't reach your Host", exact: true }).waitFor({ timeout: 10_000 })
  expect(await page.getByRole('button', { name: 'Try again', exact: true }).isVisible()).toBe(true)

  await context.setOffline(false)
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })

  await openSettings(page, 'en')
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
  await dialog.getByText('Install app', { exact: true }).waitFor({ timeout: 10_000 })
  expect(await dialog.getByRole('button', { name: 'Install', exact: true }).isVisible()).toBe(true)
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
}, 120_000)
