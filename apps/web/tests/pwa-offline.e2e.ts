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

it('reloads and returns to the app through the worker after a cross-site navigation', async () => {
  const scaffold = await launchWebScaffold({ developerTools: false })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1200, height: 800 } })
  onTestFinished(() => context.close())
  const page = await context.newPage()
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  const appUrl = page.url()
  const landingUrl = `http://localhost:${new URL(appUrl).port}/cross-site-landing`
  await context.route(landingUrl, route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><title>Landing</title><a id="open" href="${appUrl}">Open</a>`,
  }))
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (navigator.serviceWorker.controller === null) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => { resolve() }, { once: true })
      })
    }
  })

  // An external sign-in redirect and an ordinary link both reach the app as a
  // cross-site top-level navigation. Reload and back must still load the app
  // while the worker forwards the navigation.
  await page.goto(landingUrl)
  await page.click('#open')
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  await page.reload({ waitUntil: 'load' })
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  await page.goto(landingUrl)
  await page.goBack()
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  await page.reload({ waitUntil: 'load' })
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })

  // A launch URL redirects through the worker with its cookie exchange.
  const launch = await context.newPage()
  await launch.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await launch.waitForSelector('[class*="frame"]', { timeout: 30_000 })
}, 120_000)
