/** Quiet Sessions are archived automatically and remain recoverable through the archive filter. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession,
  watchConsole, webSnapshotMode,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/sidebar-auto-archive', import.meta.url))
const EXPECTED_DIR = fileURLToPath(new URL('./expected/sidebar-auto-archive', import.meta.url))
const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))
const MODE = webSnapshotMode()
const DAY_MS = 86_400_000

it('archives an old quiet Session automatically and shows it under the archive filter', async () => {
  const scaffold = await launchWebScaffold({
    autoArchiveAfterDays: 7,
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
  })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const fixture = await readFile(SEED, 'utf8')
    const now = Date.now()
    const oldId = await seedSession(scaffold, fixture, 'sidebar-auto-archive-old', undefined, { createdAt: now - 8 * DAY_MS })
    const recentId = await seedSession(scaffold, fixture, 'sidebar-auto-archive-recent', undefined, { createdAt: now - 60_000 })
    await workspace.attachSession(oldId)
    await workspace.attachSession(recentId)
    await scaffold.ctx.sessionController.rename({ sessionId: oldId, title: 'Old conversation' })
    await scaffold.ctx.sessionController.rename({ sessionId: recentId, title: 'Recent conversation' })

    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    try {
      onTestFailed(() => saveFailureShot(page, 'web-e2e-sidebar-auto-archive'))
      const console = watchConsole(page)
      await page.clock.setFixedTime(now)
      await page.goto(scaffold.authenticatedUrl)
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      const treeSelector = '[role="tree"][aria-label="Sessions"]'
      const tree = page.locator(treeSelector)
      await tree.waitFor()
      await page.getByText('Recent conversation', { exact: true }).waitFor()

      await expect.poll(() => [...scaffold.ctx.workspaceRegistry.archivedSessionIds].map(String), { timeout: 10_000 })
        .toContain(String(oldId))
      const notice = page.getByRole('alert').filter({ hasText: 'Session archived' })
      await notice.waitFor()
      expect(await notice.getByRole('button', { name: 'undo', exact: true }).count()).toBe(1)
      expect(await page.getByText('Old conversation', { exact: true }).count()).toBe(0)

      // Undo restores the Session and suppresses automatic archiving in this browser.
      await notice.getByRole('button', { name: 'undo', exact: true }).click()
      await notice.waitFor({ state: 'hidden' })
      await expect.poll(() => [...scaffold.ctx.workspaceRegistry.archivedSessionIds].map(String), { timeout: 10_000 })
        .not.toContain(String(oldId))
      const oldRow = page.getByRole('treeitem').filter({ hasText: 'Old conversation' })
      await oldRow.getByText('Old conversation', { exact: true }).waitFor()
      // Re-evaluate automatic archiving after the unarchive snapshot: the Session stays active.
      await page.getByRole('button', { name: 'View options' }).click()
      await page.getByRole('menuitem', { name: 'All conversations (show archived)', exact: true }).click()
      await page.getByRole('button', { name: 'View options' }).click()
      await page.getByRole('menuitem', { name: 'Hide archived', exact: true }).click()
      await oldRow.getByText('Old conversation', { exact: true }).waitFor()
      expect([...scaffold.ctx.workspaceRegistry.archivedSessionIds].map(String)).not.toContain(String(oldId))
      expect(await page.getByRole('alert').filter({ hasText: 'Session archived' }).count()).toBe(0)

      // Archive it manually, then show the archived filter for the golden.
      const menuButton = oldRow.getByRole('button', { name: 'Session actions for Old conversation', exact: true })
      await expect.poll(async () => {
        await oldRow.hover()
        return menuButton.isVisible()
      }, { timeout: 10_000 }).toBe(true)
      await menuButton.click()
      await page.getByRole('menuitem', { name: 'Archive session', exact: true }).click()
      await expect.poll(() => [...scaffold.ctx.workspaceRegistry.archivedSessionIds].map(String), { timeout: 10_000 })
        .toContain(String(oldId))
      const archivedNotice = page.getByRole('alert').filter({ hasText: 'Session archived' })
      await archivedNotice.waitFor()
      await archivedNotice.getByRole('button', { name: 'filter archived sessions', exact: true }).click()
      await archivedNotice.waitFor({ state: 'hidden' })
      await page.getByText('Old conversation', { exact: true }).waitFor()
      await compareOrRefreshGolden(
        join(EXPECTED_DIR, 'archived.expected.md'),
        await captureStableAria(page, treeSelector, scaffold.workspaceCwd),
        MODE,
      )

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
