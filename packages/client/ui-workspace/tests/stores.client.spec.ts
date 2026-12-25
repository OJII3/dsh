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
      settleOverrides: { one: { state: 'settled', activityAt: 10 } },
      settledShelfExpanded: true,
    }))
    const store = createWorkspaceViewStore().create()
    expect(store.getSnapshot()).toMatchObject({
      groupBy: 'flat',
      orderBy: 'manual',
      groupExpansion: { alpha: true },
      sessionOrderByAccount: { alpha: ['one'] },
      archivedFilter: 'show',
      settleOverrides: { one: { state: 'settled', activityAt: 10 } },
      settledShelfExpanded: true,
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
})
