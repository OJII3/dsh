/** Quiet Sessions fold into the drawer's Settled shelf and remain actionable there. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession,
  watchConsole, webSnapshotMode,
} from './scaffold.ts'
import { saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/sidebar-settled', import.meta.url))
const EXPECTED_DIR = fileURLToPath(new URL('./expected/sidebar-settled', import.meta.url))
const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const MODE = webSnapshotMode()
const DAY_MS = 86_400_000

it('folds automatically settled Sessions into the drawer and lets them be restored', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
  })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const fixture = await readFile(SEED, 'utf8')
    const now = Date.now()
    const oldId = await seedSession(scaffold, fixture, 'sidebar-settled-old', undefined, { createdAt: now - 8 * DAY_MS })
    const recentId = await seedSession(scaffold, fixture, 'sidebar-settled-recent', undefined, { createdAt: now - 60_000 })
    await workspace.attachSession(oldId)
    await workspace.attachSession(recentId)
    await scaffold.ctx.sessionController.rename({ sessionId: oldId, title: 'Old conversation' })
    await scaffold.ctx.sessionController.rename({ sessionId: recentId, title: 'Recent conversation' })

    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'en-US' })
    try {
      onTestFailed(() => saveFailureShot(page, 'web-e2e-sidebar-settled'))
      const console = watchConsole(page)
      await page.clock.setFixedTime(now)
      await page.addInitScript(({ account }) => {
        localStorage.setItem('dsh.workspace.view.v5', JSON.stringify({
          groupBy: 'workspace', orderBy: 'updated', groupExpansion: { [account]: true }, sessionOrderByAccount: {},
        }))
      }, { account: workspace.id })
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: 'Open sidebar', exact: true }).click()
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true })
      await drawer.waitFor()
      await drawer.getByText('Recent conversation', { exact: true }).waitFor()

      const treeSelector = '[role="tree"][aria-label="Sessions"]'
      const tree = drawer.locator(treeSelector)
      const header = tree.locator('[data-row-key="settled:header"]')
      await header.waitFor()
      expect(await header.getAttribute('aria-expanded')).toBe('false')
      expect(await header.textContent()).toContain('1')
      expect(await drawer.getByText('Old conversation', { exact: true }).count()).toBe(0)
      await compareOrRefreshGolden(
        join(EXPECTED_DIR, 'folded.expected.md'),
        await captureStableAria(page, treeSelector, scaffold.workspaceCwd),
        MODE,
      )

      await header.click()
      await expect.poll(() => header.getAttribute('aria-expanded')).toBe('true')
      await drawer.getByText('Old conversation', { exact: true }).waitFor()
      await compareOrRefreshGolden(
        join(EXPECTED_DIR, 'expanded.expected.md'),
        await captureStableAria(page, treeSelector, scaffold.workspaceCwd),
        MODE,
      )

      const oldRow = drawer.getByRole('treeitem').filter({ hasText: 'Old conversation' })
      await oldRow.getByRole('button', { name: 'Session actions for Old conversation', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Unsettle session', exact: true }).click()
      await page.getByRole('menu').waitFor({ state: 'hidden' })
      await expect.poll(() => drawer.locator('[data-row-key="settled:header"]').count()).toBe(0)
      await expect.poll(() => drawer.getByText('Old conversation', { exact: true }).count()).toBe(1)

      await oldRow.getByRole('button', { name: 'Session actions for Old conversation', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Settle session', exact: true }).click()
      await page.getByRole('menu').waitFor({ state: 'hidden' })
      const toast = page.getByRole('alert').filter({ hasText: 'Session settled' })
      await toast.waitFor()
      await expect.poll(() => drawer.locator('[data-row-key="settled:header"]').count()).toBe(1)
      await drawer.getByText('Old conversation', { exact: true }).waitFor()
      await toast.getByRole('button', { name: 'Undo', exact: true }).click()
      await toast.waitFor({ state: 'hidden' })
      await drawer.getByText('Old conversation', { exact: true }).waitFor()
      await expect.poll(() => drawer.locator('[data-row-key="settled:header"]').count()).toBe(0)

      expect(console.pageErrors).toEqual([])
      expect(console.warnings).toEqual([])
      await assertFixtureInventory(SNAPSHOT_DIR, [])
    } finally {
      await page.close()
    }
  } finally {
    await browser?.close()
    await scaffold.close()
  }
}, 120_000)
