// @vitest-environment jsdom
import { contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
/** Frame interactions with a real store and explicitly driven browser measurements. */
import type { GlobalStandardProps, RenderOpts } from '@deepseek-ai/dsh-client-ui-slots/client'
import { allowAllAccess, bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { AppFrame } from '../src/client/AppFrame.tsx'
import type { AppFrameProps } from '../src/client/AppFrame.tsx'
import type { MainPanelId, RightbarOwnerProps, SidebarOwnerProps } from '../src/client/index.ts'
import { createLayoutStore } from '../src/client/stores.ts'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']
let selectedSession: SessionId | undefined
let selectedSessionTitle: string | undefined
let workspacesReady = true
type AttentionSnapshot = Parameters<Parameters<AppFrameProps['useSessionStatus']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionStatus: AppFrameProps['useSessionStatus'] = selector => selector(noAttention)

let observers: ResizeObserverStub[]
class ResizeObserverStub {
  disconnected = false
  constructor(private callback: ResizeObserverCallback) { observers.push(this) }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void { this.disconnected = true }
  fire(): void { this.callback([], this) }
}

let frameWidth: number
let animationFrames: Map<number, FrameRequestCallback>
let nextFrame: number
let originalTitle: string
let foldedLandscape: SnapshotStore<boolean>
let sidebarOccupied: SnapshotStore<boolean>
const restoreProperties: (() => void)[] = []

function replaceProperty<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  restoreProperties.push(() => {
    if (descriptor === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, descriptor)
  })
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
}

/** Flush one browser frame without depending on the worker's timer cadence. */
function flushFrames(): void {
  for (const [id, callback] of [...animationFrames]) {
    if (!animationFrames.delete(id)) continue
    callback(0)
  }
}

function resize(width: number): void {
  frameWidth = width
  act(() => {
    for (const observer of observers) if (!observer.disconnected) observer.fire()
    flushFrames()
  })
}

function mountFrame(windowWidth = frameWidth, content?: AppFrameProps['renderSlot']) {
  vi.stubGlobal('innerWidth', windowWidth)
  const instance = createLayoutStore().create()
  const slotCalls: { key: string; props: object; options: RenderOpts | undefined }[] = []
  const renderSlot: AppFrameProps['renderSlot'] = (key, owner, options) => {
    slotCalls.push({ key, props: owner, options })
    return content?.(key, owner, options) ?? <div data-testid={`${key}-content`} data-entry-key={options?.entryKey} />
  }
  const useSessions: AppFrameProps['useSessions'] = sel => sel({
    ids: selectedSession === undefined ? [] : [selectedSession],
    byId: selectedSession === undefined ? {} : {
      [selectedSession]: {
        id: selectedSession, displayTitle: 'Test', running: false, retainedBy: { mainView: 1 }, blank: false, updatedAt: 1,
        ...(selectedSessionTitle === undefined ? {} : { title: selectedSessionTitle }),
      },
    },
    phase: 'ready',
    projectionsBySession: {},
  })
  const workspaceState: WorkspaceSnapshot = {
    items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    ...(workspacesReady ? {} : { state: 'loading' as const, phase: 'pending' as const }),
  }
  const useStore = bindSnapshotSelector(instance)
  const usePanelInfo = bindSnapshotSelector({
    getSnapshot: () => instance.getSnapshot().panelInfo,
    subscribe: listener => instance.subscribe(listener),
  })
  const element = () => (
    <AppFrame
      useStore={useStore}
      actions={instance.actions}
      renderSlot={renderSlot}
      useSessions={useSessions}
      usePanelInfo={usePanelInfo}
      useFoldedLandscape={bindSnapshotSelector(foldedLandscape)}
      useSidebarOccupied={bindSnapshotSelector(sidebarOccupied)}
      useSessionStatus={useSessionStatus}
      useSessionRetainInfo={() => undefined}
      useContextMenu={contextMenuHook()} useResource={useResource}
      useWorkspaces={sel => sel(workspaceState)}
      {...allowAllAccess}
      {...responsiveHooks()} {...themeHooks()}
      t={key => key === 'brand.localBuild' ? 'DSH Local Build' : key}
    />
  )
  const utils = render(element())
  const frame = utils.container.firstElementChild as HTMLElement
  return {
    ...utils, instance, frame, slotCalls,
    rerenderFrame: () => { utils.rerender(element()) },
    rightOwner: () => slotCalls.findLast(c => c.key === 'rightbar')!.props as RightbarOwnerProps,
    sidebarOwner: () => slotCalls.findLast(c => c.key === 'sidebar')!.props as SidebarOwnerProps,
  }
}

/* The template delegates the squeeze to the grid (jsdom does no layout, so
   specs read the specified tracks): [sidebar px, rightbar growth limit].
   The centre's protected minimum must accompany an open right track. */
function tracks(frame: HTMLElement): number[] {
  const match = /^([\d.]+)px minmax\((0|400)px, 1fr\) minmax\(0px, ([\d.]+)px\)$/.exec(frame.style.gridTemplateColumns)
  if (match === null) throw new Error(`unexpected template: ${frame.style.gridTemplateColumns}`)
  const rightbar = Number(match[3])
  if ((match[2] === '400') !== (rightbar > 0)) throw new Error(`centre minimum out of step: ${frame.style.gridTemplateColumns}`)
  return [Number(match[1]), rightbar]
}

function handleFor(frame: HTMLElement, side: 'sidebar' | 'rightbar'): HTMLElement {
  const handle = frame.querySelector<HTMLElement>(`[data-side="${side}"]`)
  if (handle === null) throw new Error(`missing ${side} resize handle`)
  return handle
}

function pointer(handle: Element, type: string, clientX: number, pointerId = 1, button = 0): void {
  act(() => { handle.dispatchEvent(new PointerEvent(type, { pointerId, clientX, button, bubbles: true })) })
}

function drag(handle: Element, fromX: number, toX: number): void {
  pointer(handle, 'pointerdown', fromX)
  pointer(handle, 'pointermove', toX)
  act(flushFrames)
  pointer(handle, 'pointerup', toX)
}

type TouchPoint = { identifier: number; clientX: number; clientY: number }

function touch(target: Element, type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', points: TouchPoint[]): void {
  const init = { touches: type === 'touchend' || type === 'touchcancel' ? [] : points, changedTouches: points }
  if (type === 'touchstart') fireEvent.touchStart(target, init)
  else if (type === 'touchmove') fireEvent.touchMove(target, init)
  else if (type === 'touchend') fireEvent.touchEnd(target, init)
  else fireEvent.touchCancel(target, init)
}

type SwipePoint = { x: number; y: number; at: number }

/** Dispatch one swipe with controlled timestamps so release velocity is deterministic. */
function swipePath(target: Element, points: readonly SwipePoint[], end: 'end' | 'cancel' = 'end'): void {
  const first = points[0]
  const last = points.at(-1)
  if (first === undefined || last === undefined) return
  const now = vi.spyOn(performance, 'now')
  let time = first.at
  now.mockImplementation(() => time)
  try {
    act(() => {
      touch(target, 'touchstart', [{ identifier: 7, clientX: first.x, clientY: first.y }])
      for (const point of points.slice(1)) {
        time = point.at
        touch(target, 'touchmove', [{ identifier: 7, clientX: point.x, clientY: point.y }])
      }
      time = last.at
      touch(target, end === 'cancel' ? 'touchcancel' : 'touchend', [{ identifier: 7, clientX: last.x, clientY: last.y }])
    })
  } finally {
    now.mockRestore()
  }
}

function swipe(target: Element, fromX: number, toX: number, fromY = 100, toY = fromY, duration = 400): void {
  swipePath(target, [
    { x: fromX, y: fromY, at: 0 },
    { x: toX, y: toY, at: duration },
  ])
}

beforeEach(() => {
  originalTitle = document.title
  frameWidth = 1920
  selectedSession = 's-test' as SessionId
  selectedSessionTitle = undefined
  workspacesReady = true
  observers = []
  animationFrames = new Map()
  nextFrame = 1
  vi.stubEnv('DSH_CLIENT_TITLE', undefined)
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  foldedLandscape = createSnapshotStore(false)
  sidebarOccupied = createSnapshotStore(true)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    animationFrames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { animationFrames.delete(id) })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    width: frameWidth, height: 1080, top: 0, left: 0, right: frameWidth, bottom: 1080,
    x: 0, y: 0, toJSON: () => ({}),
  }))
  // jsdom has no pointer capture. Each element retains the actual pointer id,
  // and teardown restores absent methods as well as existing descriptors.
  const captured = new WeakMap<Element, number>()
  replaceProperty(Element.prototype, 'setPointerCapture', function (this: Element, id: number) { captured.set(this, id) })
  replaceProperty(Element.prototype, 'releasePointerCapture', function (this: Element) { captured.delete(this) })
  replaceProperty(Element.prototype, 'hasPointerCapture', function (this: Element, id: number) { return captured.get(this) === id })
})

afterEach(() => {
  try {
    cleanup()
  } finally {
    delete document.documentElement.dataset.platform
    for (const restore of restoreProperties.splice(0).reverse()) restore()
    document.title = originalTitle
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

describe('AppFrame', () => {
  it('gives the centre the full width while no plugin occupies the sidebar', () => {
    sidebarOccupied.set(false)
    const { frame, sidebarOwner } = mountFrame()
    expect(tracks(frame)).toEqual([0, 0])
    expect(frame.querySelector('[data-side="sidebar"]')).toBeNull()
    expect(sidebarOwner()).toMatchObject({ collapsed: true, drawer: false })
    resize(600)
    expect(tracks(frame)).toEqual([0, 0])
    expect(frame.hasAttribute('data-sidebar-drawer')).toBe(false)
    expect(frame.querySelector('[data-shell-leading]')).toBeNull()
    act(() => { sidebarOccupied.set(true) })
    resize(1920)
    expect(tracks(frame)[0]).toBeGreaterThan(0)
  })

  it('localizes the product title without a configured build title', () => {
    mountFrame()
    expect(document.title).toBe('DSH Local Build')
  })

  it('follows the selected durable Session title', () => {
    vi.stubEnv('DSH_CLIENT_TITLE', 'Product')
    selectedSessionTitle = 'First'
    const { rerenderFrame } = mountFrame()
    expect(document.title).toBe('First — Product')
    selectedSessionTitle = 'Revised'
    rerenderFrame()
    expect(document.title).toBe('Revised — Product')
    selectedSession = undefined
    rerenderFrame()
    expect(document.title).toBe('Product')
  })

  it('renders owner props for the default sidebar and prospective right panel', () => {
    const { frame, rightOwner, sidebarOwner, slotCalls } = mountFrame()
    expect(tracks(frame)).toEqual([280, 0])
    expect(sidebarOwner()).toEqual({ collapsed: false, width: 280, drawer: false, animating: false })
    expect(rightOwner()).toEqual({ width: 864, viewportWidth: 1920, canShow: true })
    expect(slotCalls.find(c => c.key === 'main')).toEqual({ key: 'main', props: {}, options: { entryKey: 'conversation' } })
  })

  it('renders the column and bottom outlets without a current Session', () => {
    selectedSession = undefined
    const { frame, getByTestId } = mountFrame()
    expect(getByTestId('main-content').getAttribute('data-entry-key')).toBe('conversation')
    expect(getByTestId('sidebar-content')).toBeTruthy()
    expect(getByTestId('rightbar-content')).toBeTruthy()
    expect(getByTestId('shell.bottom-content').parentElement?.hasAttribute('data-shell-bottom')).toBe(true)
    expect(tracks(frame)).toEqual([280, 0])
  })

  it('renders both occupants before workspace baselines settle', () => {
    workspacesReady = false
    const { getByTestId } = mountFrame()
    expect(getByTestId('main-content').getAttribute('data-entry-key')).toBe('conversation')
    expect(getByTestId('rightbar-content')).toBeTruthy()
  })

  it('publishes Windows menu clearance only during collapse and sidebar width only to the right column', () => {
    const root = document.documentElement
    root.setAttribute('data-windows-titlebar', '')
    try {
      const { frame, instance, unmount } = mountFrame()
      const right = frame.querySelector<HTMLElement>('[data-rightbar-col]')!
      const width = '--dsh-windows-sidebar-width'
      const collapsed = () => root.hasAttribute('data-windows-sidebar-collapsed')
      expect(frame.style.getPropertyValue(width)).toBe('')
      expect(right.style.getPropertyValue(width)).toBe('280px')
      expect(collapsed()).toBe(false)
      act(() => { instance.actions.toggleSidebar() })
      expect(right.style.getPropertyValue(width)).toBe('0px')
      expect(collapsed()).toBe(true)
      act(() => { instance.actions.toggleSidebar() })
      expect(collapsed()).toBe(false)
      act(() => { instance.actions.toggleSidebar() })
      unmount()
      expect(collapsed()).toBe(false)
    } finally {
      root.removeAttribute('data-windows-titlebar')
    }
  })

  it.each([1920, 390])('keeps Windows caption controls mounted at %ipx with a zero-width collapsed column', (width) => {
    document.documentElement.setAttribute('data-windows-titlebar', '')
    try {
      const { frame, instance, sidebarOwner, getByTestId, queryByTestId } = mountFrame()
      if (width < 1024) resize(width)
      else act(() => { instance.actions.toggleSidebar() })
      expect(tracks(frame)[0]).toBe(0)
      expect(sidebarOwner()).toMatchObject({ collapsed: true, width: 0, drawer: false })
      expect(getByTestId('sidebar-content')).toBeTruthy()
      expect(getByTestId('sidebar-content').closest('[inert]')).toBeNull()
      // The caption row keeps the reopen controls; the darwin-only
      // shell.leading seat must not mount a duplicate set.
      expect(queryByTestId('shell.leading-content')).toBeNull()
    } finally {
      document.documentElement.removeAttribute('data-windows-titlebar')
    }
  })

  it('keeps the closed sidebar mounted at its 56px rail without a handle', () => {
    const { frame, instance, sidebarOwner, getByTestId, queryByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([56, 0])
    expect(sidebarOwner()).toEqual({ collapsed: true, width: 56, drawer: false, animating: true })
    expect(getByTestId('sidebar-content')).toBeTruthy()
    expect(frame.querySelector('[data-side="sidebar"]')).toBeNull()
    // The rail keeps the window chrome housed: no shell.leading seat.
    expect(queryByTestId('shell.leading-content')).toBeNull()
    expect(frame.querySelector('[data-shell-leading-band]')).toBeNull()
  })

  it('mounts the shell.leading seat only while the darwin collapse hides the column', () => {
    document.documentElement.dataset.platform = 'darwin'
    const { frame, instance, sidebarOwner, queryByTestId } = mountFrame()
    // The frame declares no window drag of its own: every chrome row owns its
    // run (ui-sidebar, ui-dockkit, ui-conversation, ui-plugin-manager).
    expect(frame.querySelector('[data-shell-leading-band]')).toBeNull()
    expect(queryByTestId('shell.leading-content')).toBeNull()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([0, 0])
    expect(sidebarOwner()).toEqual({ collapsed: true, width: 0, drawer: false, animating: true })
    expect(frame.querySelector('[data-shell-leading]')).not.toBeNull()
    expect(queryByTestId('shell.leading-content')).toBeTruthy()
    act(() => { instance.actions.toggleSidebar() })
    expect(queryByTestId('shell.leading-content')).toBeNull()
  })

  it('switches only the keyed main outlet when the active panel changes', () => {
    selectedSessionTitle = 'Session title'
    const { instance, frame, slotCalls, getByTestId } = mountFrame()
    const sessionId = selectedSession
    const layoutInfo = instance.getSnapshot().layoutInfo
    for (const panelId of ['panel-a' as MainPanelId, 'panel-b' as MainPanelId, null]) {
      slotCalls.length = 0
      act(() => { instance.actions.selectPanel(panelId) })
      expect(slotCalls).toEqual([{ key: 'main', props: {}, options: { entryKey: panelId ?? 'conversation' } }])
      expect(getByTestId('main-content').getAttribute('data-entry-key')).toBe(panelId ?? 'conversation')
      expect(instance.getSnapshot().panelInfo).toEqual({ activePanelId: panelId })
      expect(instance.getSnapshot().layoutInfo).toBe(layoutInfo)
      expect(tracks(frame)).toEqual([280, 0])
      expect(selectedSession).toBe(sessionId)
      expect(document.title).toBe(panelId === null ? 'Session title — DSH Local Build' : 'DSH Local Build')
    }
  })
})

describe('AppFrame normal width concessions', () => {
  it('centers the sidebar while folded in landscape and restores its width without remounting', () => {
    frameWidth = 951
    const { frame, instance, sidebarOwner, getByTestId, unmount } = mountFrame()
    act(() => { instance.actions.setSidebar(360); instance.actions.toggleSidebar() })
    const sidebar = getByTestId('sidebar-content')
    expect(tracks(frame)[0]).toBe(360)
    fireEvent.transitionEnd(frame, { propertyName: 'grid-template-columns' })
    act(() => { foldedLandscape.set(true) })
    expect(tracks(frame)).toEqual([475.5, 0])
    expect(frame.dataset.animating).toBe('true')
    expect(sidebarOwner()).toEqual({ collapsed: false, width: 475.5, drawer: false, animating: true })
    expect(frame.querySelector('[data-side="sidebar"]')).toBeNull()
    expect(getByTestId('sidebar-content')).toBe(sidebar)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)[0]).toBe(56)
    resize(767)
    expect(frame.dataset.animating).toBeUndefined()
    act(() => { instance.actions.toggleSidebar() })
    expect(sidebarOwner()).toEqual({ collapsed: false, width: 360, drawer: true, animating: true })
    resize(951)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)[0]).toBe(475.5)
    fireEvent.transitionEnd(frame, { propertyName: 'grid-template-columns' })
    act(() => { foldedLandscape.set(false) })
    expect(tracks(frame)[0]).toBe(360)
    expect(frame.dataset.animating).toBe('true')
    expect(frame.querySelector('[data-side="sidebar"]')).not.toBeNull()
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(360)
    unmount()
  })

  it('measures the frame, not the window, before choosing the first-open preference', () => {
    frameWidth = 1000
    const { instance, rightOwner } = mountFrame(1920)
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1000)
    expect(rightOwner()).toEqual({ width: 450, viewportWidth: 1000, canShow: true })
    act(() => { instance.actions.openRightbar(true, false) })
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(450)
    resize(1920)
    expect(rightOwner().width).toBe(450)
  })

  it('shrinks the right panel to 300px, drops its track, and only then squeezes center', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.setSidebar(420); instance.actions.openRightbar(true, false) })
    resize(1200)
    // The template carries the ratio-clamped preference; the panel (rightOwner
    // width) reports the resolved squeeze.
    expect(tracks(frame)).toEqual([420, 840])
    expect(rightOwner()).toEqual({ width: 380, viewportWidth: 1200, canShow: true })
    resize(1120)
    expect(tracks(frame)).toEqual([420, 784])
    resize(1119)
    expect(tracks(frame)).toEqual([420, 0])
    expect(rightOwner()).toEqual({ width: 0, viewportWidth: 1119, canShow: false })
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
    expect(instance.getSnapshot().layoutInfo).toMatchObject({ rightbarShown: true, rightbar: 864 })
    act(() => { instance.actions.closeRightbar() })
    resize(455)
    expect(tracks(frame)).toEqual([0, 0])
    resize(1920)
    expect(tracks(frame)).toEqual([420, 0])
  })

  it('uses the post-collapse left rail to permit a narrow first opening', () => {
    frameWidth = 800
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([280, 0])
    expect(rightOwner()).toEqual({ width: 344, viewportWidth: 800, canShow: true })
    act(() => { instance.actions.openRightbar(true, false) })
    expect(tracks(frame)).toEqual([56, 360])
    expect(instance.getSnapshot().layoutInfo).toMatchObject({ narrowExpanded: false, rightbar: 360 })
    expect(rightOwner().canShow).toBe(true)
  })

  it.each([[768, 312, true], [767, 345, true], [700, 300, true], [699, 0, false]] as const)('reports eligibility at %ipx', (width, rightbar, canShow) => {
    frameWidth = width
    const { instance, rightOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(rightOwner()).toEqual({ width: rightbar, viewportWidth: width, canShow })
  })

  it('does not anticipate another left collapse after the right panel is already shown', () => {
    frameWidth = 800
    const { instance, rightOwner } = mountFrame()
    act(() => { instance.actions.openRightbar(true, false); instance.actions.toggleSidebar() })
    expect(rightOwner().canShow).toBe(false)
  })

  it('auto-collapses only below 1024px and preserves the wide sidebar preference', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.setSidebar(400) })
    resize(1024)
    expect(tracks(frame)[0]).toBe(400)
    resize(1023)
    expect(tracks(frame)[0]).toBe(56)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)[0]).toBe(400)
    resize(980)
    expect(tracks(frame)[0]).toBe(400)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)[0]).toBe(56)
    resize(1920)
    expect(tracks(frame)[0]).toBe(400)
  })

  it('re-expands a wide-closed sidebar at the default width while narrow', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    resize(980)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)[0]).toBe(280)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(0)
  })
})

describe('AppFrame right panel presentation', () => {
  it('releases the fullscreen track with the instant marker while clearing fullscreen', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openRightbar(true, true) })
    expect(tracks(frame)).toEqual([280, 864])
    act(() => { instance.actions.closeRightbar() })
    expect(tracks(frame)).toEqual([280, 0])
    expect(frame.dataset.rightbarFullscreen).toBeUndefined()
    expect(frame.dataset.rightbarInstant).toBe('true')
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
    act(() => { instance.actions.closeRightbar() })
    expect(frame.dataset.rightbarInstant).toBe('true')
  })

  it('marks restoration instant without suppressing the following normal close', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openRightbar(true, true) })
    act(() => { instance.actions.openRightbar(true, false) })
    expect(tracks(frame)).toEqual([280, 864])
    expect(frame.dataset.rightbarFullscreen).toBeUndefined()
    expect(frame.dataset.rightbarInstant).toBe('true')
    act(() => { instance.actions.closeRightbar() })
    expect(tracks(frame)).toEqual([280, 0])
    expect(frame.dataset.rightbarFullscreen).toBeUndefined()
    expect(frame.dataset.rightbarInstant).toBeUndefined()
  })

  it('marks an instant report, including the narrow sidebar collapse it causes, and unmarks the next ordinary report', () => {
    const { frame, instance } = mountFrame()
    resize(1000)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([280, 0])
    act(() => { instance.actions.openRightbar(true, false, true) })
    expect(tracks(frame)).toEqual([56, 450])
    expect(frame.dataset.sidebarCollapsed).toBe('true')
    expect(frame.dataset.rightbarInstant).toBe('true')
    act(() => { instance.actions.closeRightbar(true) })
    expect(tracks(frame)).toEqual([56, 0])
    expect(frame.dataset.rightbarInstant).toBe('true')
    act(() => { instance.actions.openRightbar(true, false) })
    expect(frame.dataset.rightbarInstant).toBeUndefined()
  })

  it('grants no track to an instant report whose panel does not fit, through the occupant\'s close that follows', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.setSidebar(420) })
    // 1100 - 420 leaves 280px beside the centre's protected 400px: less than the panel's 300px floor.
    resize(1100)
    expect(rightOwner()).toMatchObject({ width: 0, canShow: false })
    act(() => { instance.actions.openRightbar(true, false, true) })
    expect(tracks(frame)).toEqual([420, 0])
    expect(rightOwner()).toMatchObject({ width: 0, canShow: false })
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
    // The occupant closes a panel that cannot show; no column moved, so nothing eases.
    act(() => { instance.actions.closeRightbar() })
    expect(tracks(frame)).toEqual([420, 0])
  })

  it.each(['setSidebar', 'toggleSidebar', 'setRightbar', 'viewport', 'open'] as const)('reenables normal transitions after %s', (action) => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openRightbar(true, true); instance.actions.closeRightbar() })
    expect(frame.dataset.rightbarInstant).toBe('true')
    act(() => {
      if (action === 'viewport') resize(1800)
      else if (action === 'open') instance.actions.openRightbar(true, false)
      else if (action === 'toggleSidebar') instance.actions.toggleSidebar()
      else instance.actions[action](350)
    })
    expect(frame.dataset.rightbarInstant).toBeUndefined()
    expect(frame.dataset.rightbarFullscreen).toBeUndefined()
  })

  it('eases tracks only across a discrete toggle, never for viewport updates', () => {
    const { frame, instance } = mountFrame()
    expect(frame.dataset.animating).toBeUndefined()
    // Window-driven track updates follow the frame edge instantly.
    resize(1600)
    expect(frame.dataset.animating).toBeUndefined()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.animating).toBe('true')
    // Foreign transition ends (e.g. the handle's left) do not settle it...
    act(() => {
      frame.dispatchEvent(Object.assign(new Event('transitionend'), { propertyName: 'left' }))
    })
    expect(frame.dataset.animating).toBe('true')
    // ...the track transition's own end does.
    act(() => {
      frame.dispatchEvent(Object.assign(new Event('transitionend'), { propertyName: 'grid-template-columns' }))
    })
    expect(frame.dataset.animating).toBeUndefined()
  })

  it('lands the responsive auto-collapse instantly, keeping user toggles eased', () => {
    const { frame, instance } = mountFrame()
    // Shrinking across the breakpoint flips the collapse in the same update as
    // the viewport change: no easing, the tracks land with the window edge.
    resize(900)
    expect(frame.dataset.sidebarCollapsed).toBe('true')
    expect(frame.dataset.animating).toBeUndefined()
    // A user toggle at the now-stable viewport still eases.
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.animating).toBe('true')
  })

  it('skips drawer entry motion from a collapsed rail while retaining explicit toggle motion', () => {
    const { frame, instance } = mountFrame()
    resize(768)
    expect(frame.dataset.sidebarInstant).toBeUndefined()
    resize(767)
    expect(frame.dataset.sidebarInstant).toBe('true')
    resize(766)
    expect(frame.dataset.sidebarInstant).toBe('true')
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.sidebarInstant).toBeUndefined()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.sidebarInstant).toBeUndefined()
    resize(768)
    resize(767)
    expect(frame.dataset.sidebarInstant).toBe('true')
  })

  it('retains drawer entry motion when resizing an expanded sidebar', () => {
    const { frame } = mountFrame()
    resize(767)
    expect(frame.dataset.sidebarCollapsed).toBe('true')
    expect(frame.dataset.sidebarInstant).toBeUndefined()
  })

  it('animates the rightbar track flip and settles by timeout without a transition end', () => {
    vi.useFakeTimers()
    try {
      const { frame, instance } = mountFrame()
      act(() => { instance.actions.openRightbar(true, false) })
      expect(frame.dataset.animating).toBe('true')
      // Covered or reduced-motion frames fire no transitionend; the timeout settles.
      act(() => { vi.advanceTimersByTime(600) })
      expect(frame.dataset.animating).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps fullscreen suppression independent from resetting the instant marker', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openRightbar(true, true) })
    act(() => { instance.actions.setSidebar(350) })
    expect(frame.dataset.rightbarInstant).toBeUndefined()
    expect(frame.dataset.rightbarFullscreen).toBe('true')
  })

  it('preserves normal tracks through fullscreen and hides the outer resize handle', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.openRightbar(true, false) })
    expect(tracks(frame)).toEqual([280, 864])
    expect(handleFor(frame, 'rightbar').style.left).toBe('1056px')
    act(() => { instance.actions.openRightbar(true, true) })
    expect(tracks(frame)).toEqual([280, 864])
    expect(rightOwner().width).toBe(864)
    expect(frame.dataset.rightbarFullscreen).toBe('true')
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
    act(() => { instance.actions.openRightbar(true, false) })
    expect(tracks(frame)).toEqual([280, 864])
    expect(handleFor(frame, 'rightbar').style.left).toBe('1056px')
    expect(frame.dataset.rightbarFullscreen).toBeUndefined()
    act(() => { instance.actions.closeRightbar() })
    expect(tracks(frame)).toEqual([280, 0])
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
    expect(frame.dataset.rightbarFullscreen).toBeUndefined()
  })

  it('inserts a fullscreen track and its transition-suppression marker in the same render', () => {
    const { frame, instance } = mountFrame()
    expect(tracks(frame)).toEqual([280, 0])
    expect(frame.dataset.rightbarFullscreen).toBeUndefined()
    act(() => { instance.actions.openRightbar(true, true) })
    expect(tracks(frame)).toEqual([280, 864])
    expect(frame.dataset.rightbarFullscreen).toBe('true')
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
    act(() => { instance.actions.openRightbar(true, false) })
    expect(tracks(frame)).toEqual([280, 864])
    expect(frame.dataset.rightbarFullscreen).toBeUndefined()
  })

  it('retains fullscreen without a track when normal columns cannot fit', () => {
    frameWidth = 699
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.openRightbar(false, true) })
    expect(tracks(frame)).toEqual([0, 0])
    expect(rightOwner()).toEqual({ width: 0, viewportWidth: 699, canShow: false })
    expect(instance.getSnapshot().layoutInfo.rightbarShown).toBe(true)
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
  })

  it('keeps resolved panel width independent of the requested track', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.openRightbar(false, false) })
    resize(1100)
    expect(tracks(frame)).toEqual([280, 0])
    expect(rightOwner().width).toBe(420)
    drag(handleFor(frame, 'rightbar'), 680, 690)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(410)
    expect(rightOwner().width).toBe(410)
    expect(tracks(frame)[1]).toBe(0)
  })
})

describe('AppFrame pointer resizing', () => {
  it('updates columns during the gesture and freezes the drag-start width', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    pointer(handle, 'pointerdown', 280)
    expect(frame.dataset.dragging).toBe('true')
    pointer(handle, 'pointermove', 320)
    pointer(handle, 'pointermove', 340)
    expect(animationFrames.size).toBe(1)
    act(flushFrames)
    expect(tracks(frame)[0]).toBe(340)
    pointer(handle, 'pointermove', 360)
    act(flushFrames)
    expect(tracks(frame)[0]).toBe(360)
    pointer(handle, 'pointerup', 360)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(360)
    expect(frame.dataset.dragging).toBeUndefined()
    expect(handle.hasPointerCapture(1)).toBe(false)
  })

  it('tells the sidebar its width eases with the tracks only outside a drag', () => {
    const { frame, instance, sidebarOwner } = mountFrame()
    expect(sidebarOwner().animating).toBe(false)
    act(() => { instance.actions.toggleSidebar() })
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.hasAttribute('data-animating')).toBe(true)
    expect(sidebarOwner().animating).toBe(true)
    pointer(handleFor(frame, 'sidebar'), 'pointerdown', 280)
    expect(frame.hasAttribute('data-animating')).toBe(true)
    expect(sidebarOwner().animating).toBe(false)
  })

  it('starts a conceded right drag at its actual width, shared by panel and track', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.openRightbar(true, false) })
    resize(1100)
    const handle = handleFor(frame, 'rightbar')
    expect(rightOwner().width).toBe(420)
    expect(tracks(frame)[1]).toBe(770)
    expect(handle.style.left).toBe('680px')
    drag(handle, 680, 690)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(410)
    expect(rightOwner().width).toBe(410)
    expect(tracks(frame)[1]).toBe(410)
    expect(handle.style.left).toBe('690px')
  })

  it('keeps a conceded right preference on a press without travel', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.openRightbar(true, false) })
    resize(1100)
    const handle = handleFor(frame, 'rightbar')
    pointer(handle, 'pointerdown', 680)
    pointer(handle, 'pointermove', 680)
    act(flushFrames)
    pointer(handle, 'pointerup', 680)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(864)
    expect(rightOwner().width).toBe(420)
    pointer(handle, 'pointerdown', 680)
    pointer(handle, 'pointermove', 700)
    pointer(handle, 'pointerup', 680)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(420)
  })

  it('widens to the 70% limit and shrinks to 300px through pointer input', () => {
    frameWidth = 3000
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar(); instance.actions.openRightbar(true, false) })
    drag(handleFor(frame, 'rightbar'), 1650, 0)
    expect(rightOwner().width).toBe(2100)
    expect(tracks(frame)[1]).toBe(2100)
    drag(handleFor(frame, 'rightbar'), 900, 3000)
    expect(rightOwner().width).toBe(300)
    expect(tracks(frame)[1]).toBe(300)
  })

  it('commits the pointerup coordinate and cancels its pending animation frame', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    pointer(handle, 'pointerdown', 280)
    pointer(handle, 'pointermove', 320)
    pointer(handle, 'pointerup', 360)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(360)
    expect(animationFrames.size).toBe(0)
    act(flushFrames)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(360)
  })

  it('ignores uncaptured motion, secondary buttons, and a second pointer', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    pointer(handle, 'pointermove', 500, 9)
    pointer(handle, 'pointerup', 500, 9)
    pointer(handle, 'pointercancel', 500, 9)
    pointer(handle, 'pointerdown', 500, 9, 2)
    expect(frame.dataset.dragging).toBeUndefined()
    pointer(handle, 'pointerdown', 280)
    pointer(handle, 'pointerdown', 500, 9)
    pointer(handle, 'pointermove', 500, 9)
    pointer(handle, 'pointerup', 500, 9)
    expect(animationFrames.size).toBe(0)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(280)
    pointer(handle, 'pointerup', 300)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(300)
  })

  it.each(['pointercancel', 'lostpointercapture'])('ends %s without committing queued motion', (event) => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    pointer(handle, 'pointerdown', 280)
    pointer(handle, 'pointermove', 340)
    if (event === 'lostpointercapture') handle.releasePointerCapture(1)
    pointer(handle, event, 340)
    act(flushFrames)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(280)
    expect(animationFrames.size).toBe(0)
    expect(frame.dataset.dragging).toBeUndefined()
    expect(handle.hasPointerCapture(1)).toBe(false)
  })

  it.each(['fullscreen', 'close', 'unmount'])('cancels a pending drag on %s', (change) => {
    const { frame, instance, unmount } = mountFrame()
    act(() => { instance.actions.openRightbar(true, false) })
    const handle = handleFor(frame, 'rightbar')
    pointer(handle, 'pointerdown', 1056)
    pointer(handle, 'pointermove', 1000)
    act(() => {
      if (change === 'fullscreen') instance.actions.openRightbar(true, true)
      else if (change === 'close') instance.actions.closeRightbar()
      else unmount()
    })
    const settled = instance.getSnapshot()
    act(flushFrames)
    expect(instance.getSnapshot()).toBe(settled)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(864)
    expect(animationFrames.size).toBe(0)
    expect(handle.hasPointerCapture(1)).toBe(false)
    if (change !== 'unmount') expect(frame.dataset.dragging).toBeUndefined()
  })
})

describe('AppFrame frame measurement lifecycle', () => {
  it('coalesces observer reports and publishes the latest frame measurement', () => {
    const { instance, rightOwner } = mountFrame()
    const observer = observers.at(-1)!
    act(() => {
      frameWidth = 900
      observer.fire()
      frameWidth = 1200
      observer.fire()
    })
    expect(animationFrames.size).toBe(1)
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1920)
    act(flushFrames)
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1200)
    expect(rightOwner().viewportWidth).toBe(1200)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBeNull()
  })

  it('retains the last positive measurement while the frame is hidden', () => {
    const { instance, rightOwner } = mountFrame()
    resize(0)
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1920)
    expect(rightOwner().viewportWidth).toBe(1920)
  })

  it('disconnects the observer and prevents queued or late reports after unmount', () => {
    const { instance, unmount } = mountFrame()
    const observer = observers.at(-1)!
    frameWidth = 800
    act(() => { observer.fire() })
    expect(animationFrames.size).toBe(1)
    unmount()
    expect(observer.disconnected).toBe(true)
    expect(animationFrames.size).toBe(0)
    act(() => { observer.fire(); flushFrames() })
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1920)
    expect(animationFrames.size).toBe(0)
  })
})

describe('sidebar drawer', () => {
  it('opens the collapsed drawer on a right touch swipe across the chat content', () => {
    frameWidth = 390
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    swipe(getByTestId('main-content'), 30, 240, 100, 100, 1000)
    expect(sidebarOwner().collapsed).toBe(false)
    expect(instance.getSnapshot().layoutInfo.narrowExpanded).toBe(true)
  })

  it('follows the finger and restores the closed drawer when the touch is cancelled', () => {
    frameWidth = 390
    const { frame, sidebarOwner, getByTestId } = mountFrame()
    const main = getByTestId('main-content')
    const sidebar = getByTestId('sidebar-content').parentElement!
    const mask = frame.querySelector<HTMLElement>('[data-sidebar-mask]')!
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(0)
    try {
      act(() => {
        touch(main, 'touchstart', [{ identifier: 7, clientX: 30, clientY: 100 }])
        touch(main, 'touchmove', [{ identifier: 7, clientX: 225, clientY: 100 }])
      })
      expect(frame.hasAttribute('data-sidebar-swiping')).toBe(true)
      expect(frame.hasAttribute('data-sidebar-instant')).toBe(false)
      expect(sidebar.style.transform).toBe('translateX(-50%)')
      expect(mask.style.opacity).toBe('0.5')
      act(() => { touch(main, 'touchcancel', [{ identifier: 7, clientX: 170, clientY: 100 }]) })
      expect(frame.hasAttribute('data-sidebar-swiping')).toBe(false)
      expect(sidebar.style.transform).toBe('')
      expect(mask.style.opacity).toBe('')
      expect(sidebarOwner().collapsed).toBe(true)
    } finally {
      now.mockRestore()
    }
  })

  it('opens on a fast right fling even before half travel', () => {
    frameWidth = 390
    const { sidebarOwner, getByTestId } = mountFrame()
    swipe(getByTestId('main-content'), 30, 60, 100, 100, 50)
    expect(sidebarOwner().collapsed).toBe(false)
  })

  it('closes on a fast left fling even after dragging past half travel', () => {
    frameWidth = 390
    const { frame, sidebarOwner, getByTestId } = mountFrame()
    const main = getByTestId('main-content')
    swipePath(main, [
      { x: 30, y: 100, at: 0 },
      { x: 260, y: 100, at: 300 },
      { x: 250, y: 100, at: 320 },
      { x: 240, y: 100, at: 340 },
    ])
    expect(sidebarOwner().collapsed).toBe(true)
    expect(frame.hasAttribute('data-sidebar-swiping')).toBe(false)
  })

  it('closes the open drawer on a left touch swipe across the drawer', () => {
    frameWidth = 390
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(sidebarOwner().collapsed).toBe(false)
    swipe(getByTestId('sidebar-content'), 240, 30, 100, 100, 1000)
    expect(sidebarOwner().collapsed).toBe(true)
    expect(instance.getSnapshot().layoutInfo.narrowExpanded).toBe(false)
  })

  it('follows the finger while closing and restores the open drawer when the touch is cancelled', () => {
    frameWidth = 390
    const { frame, instance, sidebarOwner, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    const drawer = getByTestId('sidebar-content')
    const sidebar = drawer.parentElement!
    const mask = frame.querySelector<HTMLElement>('[data-sidebar-mask]')!
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(0)
    try {
      act(() => {
        touch(drawer, 'touchstart', [{ identifier: 7, clientX: 250, clientY: 100 }])
        touch(drawer, 'touchmove', [{ identifier: 7, clientX: 55, clientY: 100 }])
      })
      expect(frame.hasAttribute('data-sidebar-swiping')).toBe(true)
      expect(sidebar.style.transform).toBe('translateX(-50%)')
      expect(mask.style.opacity).toBe('0.5')
      act(() => { touch(drawer, 'touchcancel', [{ identifier: 7, clientX: 110, clientY: 100 }]) })
      expect(frame.hasAttribute('data-sidebar-swiping')).toBe(false)
      expect(sidebar.style.transform).toBe('')
      expect(mask.style.opacity).toBe('')
      expect(sidebarOwner().collapsed).toBe(false)
    } finally {
      now.mockRestore()
    }
  })

  it('closes the open drawer on a fast left fling before half travel', () => {
    frameWidth = 390
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    swipe(getByTestId('sidebar-content'), 200, 150, 100, 100, 50)
    expect(sidebarOwner().collapsed).toBe(true)
  })

  it('keeps the drawer open on a fast right fling after dragging past half travel', () => {
    frameWidth = 390
    const { frame, instance, sidebarOwner, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    swipePath(getByTestId('sidebar-content'), [
      { x: 250, y: 100, at: 0 },
      { x: 30, y: 100, at: 300 },
      { x: 40, y: 100, at: 320 },
      { x: 50, y: 100, at: 340 },
    ])
    expect(sidebarOwner().collapsed).toBe(false)
    expect(frame.hasAttribute('data-sidebar-swiping')).toBe(false)
  })

  it.each([
    ['vertical swipe', 200, 200, 100, 240],
    ['right swipe', 100, 260, 100, 100],
    ['short swipe', 200, 170, 100, 100],
  ] as const)('does not close the open drawer on a %s', (_label, fromX, toX, fromY, toY) => {
    frameWidth = 390
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    swipe(getByTestId('sidebar-content'), fromX, toX, fromY, toY)
    expect(sidebarOwner().collapsed).toBe(false)
    expect(instance.getSnapshot().layoutInfo.narrowExpanded).toBe(true)
  })

  it('leaves a leftward swipe to a horizontally scrolled element in the drawer', () => {
    frameWidth = 390
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    const drawer = getByTestId('sidebar-content')
    const scroller = document.createElement('div')
    scroller.style.overflowX = 'auto'
    Object.defineProperties(scroller, {
      scrollLeft: { value: 0, configurable: true },
      scrollWidth: { value: 200, configurable: true },
      clientWidth: { value: 100, configurable: true },
    })
    drawer.appendChild(scroller)
    swipe(scroller, 200, 30, 100, 100, 100)
    expect(sidebarOwner().collapsed).toBe(false)
    expect(instance.getSnapshot().layoutInfo.narrowExpanded).toBe(true)
  })

  it('expands the collapsed rail on a right touch swipe', () => {
    frameWidth = 900
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    expect(sidebarOwner().collapsed).toBe(true)
    swipe(getByTestId('main-content'), 80, 200)
    expect(sidebarOwner().collapsed).toBe(false)
    expect(instance.getSnapshot().layoutInfo.narrowExpanded).toBe(true)
  })

  it.each([
    ['vertical swipe', 40, 40, 60, 180],
    ['left swipe', 180, 40, 100, 100],
    ['short swipe', 40, 80, 100, 100],
  ] as const)('does not open the drawer on a %s', (_label, fromX, toX, fromY, toY) => {
    frameWidth = 390
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    swipe(getByTestId('main-content'), fromX, toX, fromY, toY)
    expect(sidebarOwner().collapsed).toBe(true)
    expect(instance.getSnapshot().layoutInfo.narrowExpanded).toBe(false)
  })

  it('ignores a mouse drag', () => {
    frameWidth = 390
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    const main = getByTestId('main-content')
    act(() => {
      main.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 40, clientY: 100, bubbles: true }))
      main.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 180, clientY: 100, bubbles: true }))
      main.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'mouse', clientX: 180, clientY: 100, bubbles: true }))
    })
    expect(sidebarOwner().collapsed).toBe(true)
    expect(instance.getSnapshot().layoutInfo.narrowExpanded).toBe(false)
  })

  it('leaves a rightward swipe to a horizontally scrolled element', () => {
    frameWidth = 390
    const { instance, sidebarOwner, getByTestId } = mountFrame()
    const main = getByTestId('main-content')
    const scroller = document.createElement('div')
    scroller.style.overflowX = 'auto'
    Object.defineProperties(scroller, {
      scrollLeft: { value: 20, configurable: true },
      scrollWidth: { value: 200, configurable: true },
      clientWidth: { value: 100, configurable: true },
    })
    main.appendChild(scroller)
    swipe(scroller, 30, 140)
    expect(sidebarOwner().collapsed).toBe(true)
    expect(instance.getSnapshot().layoutInfo.narrowExpanded).toBe(false)
  })

  it('ignores a cancelled or multi-touch swipe', () => {
    frameWidth = 390
    const { sidebarOwner, getByTestId } = mountFrame()
    const main = getByTestId('main-content')
    const start = { identifier: 1, clientX: 30, clientY: 100 }
    act(() => {
      touch(main, 'touchstart', [start])
      touch(main, 'touchcancel', [start])
      touch(main, 'touchend', [{ identifier: 1, clientX: 140, clientY: 100 }])
      touch(main, 'touchstart', [start, { identifier: 2, clientX: 200, clientY: 100 }])
      touch(main, 'touchend', [{ identifier: 1, clientX: 140, clientY: 100 }])
    })
    expect(sidebarOwner().collapsed).toBe(true)
    cleanup()
    sidebarOccupied.set(false)
    const next = mountFrame()
    swipe(next.getByTestId('main-content'), 30, 200)
    expect(next.sidebarOwner().collapsed).toBe(true)
    expect(next.instance.getSnapshot().layoutInfo.narrowExpanded).toBe(false)
  })

  it('cancels an unfinished drawer toggle animation at the rail breakpoint', () => {
    frameWidth = 390
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.hasAttribute('data-animating')).toBe(true)
    resize(768)
    expect(frame.hasAttribute('data-animating')).toBe(false)
  })

  it('keeps the main content at full width while opening and closing the retained drawer', () => {
    frameWidth = 390
    const { frame, instance, sidebarOwner, getByTestId } = mountFrame()
    const sidebar = getByTestId('sidebar-content')
    const main = getByTestId('main-content')
    const leading = getByTestId('shell.leading-content')
    expect(tracks(frame)).toEqual([0, 0])
    expect(sidebarOwner()).toEqual({ collapsed: true, width: 390, drawer: true, animating: false })
    expect(sidebar.parentElement?.hasAttribute('inert')).toBe(true)
    const mask = frame.querySelector('[data-sidebar-mask]')
    expect(mask).not.toBeNull()
    fireEvent.click(mask!)
    expect(sidebarOwner().collapsed).toBe(true)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([0, 0])
    expect(sidebarOwner().collapsed).toBe(false)
    expect(sidebar.parentElement?.hasAttribute('inert')).toBe(false)
    expect(main.closest('[inert]')).not.toBeNull()
    expect(leading.closest('[inert]')).not.toBeNull()
    expect(frame.querySelector('[data-side="sidebar"]')).toBeNull()
    fireEvent.click(frame.querySelector('[aria-hidden="true"]')!)
    expect(sidebarOwner().collapsed).toBe(true)
    expect(main.closest('[inert]')).toBeNull()
    expect(getByTestId('sidebar-content')).toBe(sidebar)
    expect(getByTestId('main-content')).toBe(main)
    expect(getByTestId('shell.leading-content')).toBe(leading)
    expect(frame.querySelector('[data-sidebar-mask]')).toBe(mask)
  })

  it('fills the frame at 480px and returns to the sidebar preference at 481px', () => {
    frameWidth = 480
    const { getByTestId, instance, sidebarOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    const sidebar = getByTestId('sidebar-content').parentElement!
    expect(sidebarOwner()).toMatchObject({ collapsed: false, drawer: true, width: 480 })
    expect(sidebar.style.width).toBe('480px')
    resize(481)
    expect(sidebarOwner()).toMatchObject({ collapsed: false, drawer: true, width: 280 })
    expect(sidebar.style.width).toBe('280px')
  })

  it('closes the drawer on navigation and restores the rail at 768px', () => {
    frameWidth = 767
    const { frame, instance, sidebarOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    act(() => { instance.actions.selectPanel('plugins' as MainPanelId) })
    expect(sidebarOwner().collapsed).toBe(true)
    act(() => { instance.actions.toggleSidebar() })
    resize(768)
    expect(sidebarOwner()).toEqual({ collapsed: true, width: 56, drawer: false, animating: false })
    expect(tracks(frame)).toEqual([56, 0])
    resize(767)
    expect(sidebarOwner().collapsed).toBe(true)
    expect(tracks(frame)).toEqual([0, 0])
  })
})
