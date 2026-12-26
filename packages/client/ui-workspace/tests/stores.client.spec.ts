// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { createWorkspaceViewStore } from '../src/client/stores.ts'

const STORAGE_KEY = 'dsh.workspace.view.v5'

describe('createWorkspaceViewStore persistence', () => {
  beforeEach(() => { localStorage.clear() })

  it('starts a fresh profile on the flat list with the updated order', () => {
    const store = createWorkspaceViewStore().create()
    expect(store.getSnapshot()).toMatchObject({
      groupBy: 'flat',
      orderBy: 'updated',
      flatDefaultApplied: true,
    })
  })

  it('migrates older workspace-grouped v5 snapshots to the flat default once', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      groupBy: 'workspace-tree',
      orderBy: 'manual',
      groupExpansion: { alpha: true },
      sessionOrderByAccount: { alpha: ['one'] },
      archivedFilter: 'show',
    }))
    const store = createWorkspaceViewStore().create()
    expect(store.getSnapshot()).toMatchObject({
      groupBy: 'flat',
      orderBy: 'manual',
      groupExpansion: { alpha: true },
      sessionOrderByAccount: { alpha: ['one'] },
      archivedFilter: 'show',
      flatDefaultApplied: true,
    })
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({
      groupBy: 'flat',
      flatDefaultApplied: true,
    })
  })

  it('preserves a workspace grouping chosen after the migration', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      groupBy: 'workspace',
      orderBy: 'updated',
      groupExpansion: {},
      sessionOrderByAccount: {},
      flatDefaultApplied: true,
    }))
    const store = createWorkspaceViewStore().create()
    expect(store.getSnapshot().groupBy).toBe('workspace')
  })

  it('ignores extra fields from older v5 snapshots', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      groupBy: 'flat',
      orderBy: 'updated',
      groupExpansion: {},
      sessionOrderByAccount: {},
      archivedFilter: 'default',
      flatDefaultApplied: true,
      settleOverrides: { one: { state: 'settled', activityAt: 10 } },
      settledShelfExpanded: true,
    }))
    const store = createWorkspaceViewStore().create()
    expect(store.getSnapshot()).toMatchObject({
      groupBy: 'flat',
      orderBy: 'updated',
      archivedFilter: 'default',
      flatDefaultApplied: true,
    })
  })

  it('persists browser-local unarchive suppressions and prunes entries after a newer prompt', () => {
    const store = createWorkspaceViewStore().create()
    store.actions.suppressAutoArchive('one', 10)
    store.actions.suppressAutoArchive('two', 20)
    expect(store.getSnapshot().autoArchiveSuppressions).toEqual({ one: 10, two: 20 })
    const restored = createWorkspaceViewStore().create()
    expect(restored.getSnapshot().autoArchiveSuppressions).toEqual({ one: 10, two: 20 })
    restored.actions.suppressAutoArchive('one', 5)
    expect(restored.getSnapshot().autoArchiveSuppressions).toEqual({ one: 10, two: 20 })
    restored.actions.pruneAutoArchiveSuppressions({ one: { updatedAt: 11 } })
    expect(restored.getSnapshot().autoArchiveSuppressions).toEqual({ two: 20 })
    restored.actions.pruneAutoArchiveSuppressions({ two: { updatedAt: 20 } })
    expect(restored.getSnapshot().autoArchiveSuppressions).toEqual({ two: 20 })
  })
})
