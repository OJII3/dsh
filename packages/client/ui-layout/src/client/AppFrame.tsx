/**
 * Computes the frame's grid and resize handles. Each column owns its Session binding. The right track
 * reserves space for the independently positioned panel and can stay reserved during fullscreen.
 * @see [Understand the implementation](../../README.md#understand-the-implementation)
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, Ref } from 'react'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { CENTER_MIN, clampWidth, computeColumns, computeDrawerWidth, RIGHTBAR_DEFAULT_RATIO, RIGHTBAR_MAX_RATIO, RIGHTBAR_MIN, SIDEBAR_AUTO_COLLAPSE, SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT, SIDEBAR_DRAWER_BREAKPOINT } from './columns.ts'
import { DocumentTitle } from './DocumentTitle.tsx'
import type { createLayoutStore } from './stores.ts'
import css from './AppFrame.module.css'

/** Browser posture and sidebar occupancy supplied by the root registration. */
export interface AppFrameInjected {
  hooks: {
    foldedLandscape: HostObservable<boolean>
    /** Whether a plugin occupies the `sidebar` slot; an unoccupied frame reserves no sidebar column. */
    sidebarOccupied: HostObservable<boolean>
  }
}

/** Full composed props: runtime, child slots, store, locale, and injected posture. */
export type AppFrameProps =
  & PropsRuntime<'root'>
  & PropsRenderSlots<'sidebar' | 'main' | 'rightbar' | 'shell.bottom' | 'shell.overlay' | 'shell.leading'>
  & PropsStore<ReturnType<typeof createLayoutStore>>
  & PropsLocale<'common'>
  & InjectFace<AppFrameInjected>

/**
 * Inert attribute props. React 18 forwards `inert` only as a string, and React 19 treats an empty
 * string as false; a non-empty string sets the attribute under both. Typed `object` because React 18's
 * DOM types omit `inert` and React 19's declare it boolean.
 */
function inertProps(inert: boolean): object {
  return inert ? { inert: 'inert' } : {}
}

/** Center column grid item (session-body building block). */
function CenterColumn(props: {
  children?: ReactNode
  inert: boolean
  columnRef: Ref<HTMLDivElement>
}) {
  return <div
    ref={props.columnRef}
    className={css.centerCol}
    {...inertProps(props.inert)}
  >{props.children}</div>
}

/** Minimum horizontal touch travel that expands the collapsed rail. */
const SWIPE_OPEN_DISTANCE = 60
/** Horizontal travel before a drawer gesture claims the touch from scrolling. */
const SWIPE_SLOP = 8
/** Drawer travel fraction that opens on a slow release. */
const SWIPE_OPEN_FRACTION = 0.5
/** Release velocity in px/ms that decides the drawer direction regardless of travel. */
const SWIPE_FLING_VELOCITY = 0.35
/** Trailing touch history used to measure release velocity. */
const SWIPE_VELOCITY_WINDOW_MS = 100

/** One touch sample used for release velocity. */
type SwipeSample = { x: number; at: number }

/** Touch state tracked from one center-column touchstart to its release. */
type SwipeGesture = {
  identifier: number
  startX: number
  startY: number
  dragging: boolean
  samples: SwipeSample[]
}

/**
 * Whether a horizontal touch that begins inside a scrollable element should pan
 * that element instead of driving the drawer. `direction` is the finger travel:
 * 1 for rightward and -1 for leftward.
 */
function swipePansScroll(target: EventTarget | null, boundary: HTMLElement | null, direction: 1 | -1): boolean {
  let node = target instanceof Element ? target : null
  while (node !== null && node !== boundary) {
    if (node.scrollWidth > node.clientWidth) {
      const overflowX = getComputedStyle(node).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') {
        const pans = direction === 1
          ? node.scrollLeft > 0
          : node.scrollLeft < node.scrollWidth - node.clientWidth
        if (pans) return true
      }
    }
    node = node.parentElement
  }
  return false
}

/** Subscribe to the main key without subscribing the column frame to each panel id. */
function MainPanel({ usePanelInfo, renderSlot }: Pick<PropsRuntime<'root'>, 'usePanelInfo'> & PropsRenderSlots<'main'>) {
  const panelId = usePanelInfo(info => info.activePanelId)
  return <div className={css.mainPanel} data-global-panel={panelId !== null || undefined}>
    {renderSlot('main', {}, { entryKey: panelId ?? 'conversation' })}
  </div>
}

/**
 * Right column grid item. Zero-width unless the occupant asked for a track; the
 * occupant's panel is positioned against the column's right edge, which never
 * moves, so it can hang over the centre when there is no track.
 */
function RightbarColumn(props: { children?: ReactNode; inert: boolean; windowsSidebarWidth: number | undefined }) {
  const style = props.windowsSidebarWidth === undefined ? undefined
    : { '--dsh-windows-sidebar-width': `${props.windowsSidebarWidth}px` } as CSSProperties
  return <div className={css.rightbarCol} data-rightbar-col style={style} {...inertProps(props.inert)}>{props.children}</div>
}

/** The preload mounts its menu beside the app root, sometimes after the frame. */
function markCollapsedCaption(column: HTMLDivElement | null): void {
  document.documentElement.toggleAttribute('data-windows-sidebar-collapsed', column !== null)
}

/**
 * One drag handle: pointer capture, rAF-throttled dx reports against the drag-start origin.
 * A press that never leaves its origin reports nothing, so it cannot replace a
 * width preference with the rendered drag base.
 * `side` keys the hover-reveal CSS to the owning column.
 */
function DragHandle(props: { side: 'sidebar' | 'rightbar'; left: number; onStart: () => void; onDrag: (dx: number) => void; onEnd: () => void }) {
  const [dragging, setDragging] = useState(false)
  const origin = useRef(0)
  const latest = useRef(0)
  const moved = useRef(false)
  const frame = useRef<number | null>(null)
  const capture = useRef<{ element: HTMLDivElement; id: number } | null>(null)
  const callbacks = useRef({ onStart: props.onStart, onDrag: props.onDrag, onEnd: props.onEnd })
  callbacks.current = { onStart: props.onStart, onDrag: props.onDrag, onEnd: props.onEnd }

  const endDrag = useCallback(() => {
    const active = capture.current
    if (active === null) return
    capture.current = null
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null }
    if (active.element.hasPointerCapture(active.id)) active.element.releasePointerCapture(active.id)
    setDragging(false)
    callbacks.current.onEnd()
  }, [])
  useEffect(() => endDrag, [endDrag])

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || capture.current !== null) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    capture.current = { element: e.currentTarget, id: e.pointerId }
    origin.current = e.clientX
    latest.current = e.clientX
    moved.current = false
    callbacks.current.onStart()
    setDragging(true)
  }, [])
  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id !== e.pointerId) return
    latest.current = e.clientX
    if (e.clientX !== origin.current) moved.current = true
    if (!moved.current) return
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null
      callbacks.current.onDrag(latest.current - origin.current)
    })
  }, [])
  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id !== e.pointerId) return
    if (moved.current || e.clientX !== origin.current) callbacks.current.onDrag(e.clientX - origin.current)
    endDrag()
  }, [endDrag])
  const onPointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id === e.pointerId) endDrag()
  }, [endDrag])

  return (
    <div
      className={css.handle}
      style={{ left: props.left }}
      data-side={props.side}
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
    />
  )
}

/** The three-column frame (see module doc). */
export function AppFrame({
  useStore,
  useSessions,
  usePanelInfo,
  useFoldedLandscape,
  useSidebarOccupied,
  actions,
  renderSlot,
  t,
}: AppFrameProps) {
  const layoutInfo = useStore(state => state.layoutInfo)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const viewport = layoutInfo.viewportWidth
  const foldedLandscape = useFoldedLandscape(matches => matches)
  const sidebarOccupied = useSidebarOccupied(occupied => occupied)

  // Track the frame's own box (not the window): rAF-throttled ResizeObserver.
  useLayoutEffect(() => {
    const el = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (el === null) return
    let raf: number | null = null
    let disposed = false
    const measure = () => {
      const width = el.getBoundingClientRect().width
      if (width > 0) actions.setViewportWidth(width)
    }
    measure()
    const observer = new ResizeObserver(() => {
      if (disposed) return
      raf ??= requestAnimationFrame(() => {
        raf = null
        measure()
      })
    })
    observer.observe(el)
    return () => {
      disposed = true
      observer.disconnect()
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [actions])

  const narrow = viewport < SIDEBAR_AUTO_COLLAPSE
  const windowsTitlebar = document.documentElement.hasAttribute('data-windows-titlebar')
  const drawer = sidebarOccupied && viewport < SIDEBAR_DRAWER_BREAKPOINT && !windowsTitlebar
  const centeredSidebar = foldedLandscape && viewport >= SIDEBAR_DRAWER_BREAKPOINT
  const sidebarCollapsed = !sidebarOccupied || (narrow ? !layoutInfo.narrowExpanded : layoutInfo.sidebar === 0)
  const drawerOpen = drawer && !sidebarCollapsed
  // Entering drawer mode from a collapsed rail hides the backing immediately.
  const [sidebarTransition, setSidebarTransition] = useState({ drawer, collapsed: sidebarCollapsed, instant: true })
  if (sidebarTransition.drawer !== drawer || sidebarTransition.collapsed !== sidebarCollapsed) {
    setSidebarTransition({ drawer, collapsed: sidebarCollapsed, instant: drawer && sidebarCollapsed && sidebarTransition.collapsed })
  }
  const sidebarPreference = sidebarCollapsed
    ? 0
    : layoutInfo.sidebar === 0 ? SIDEBAR_DEFAULT : layoutInfo.sidebar
  const rightbarPreference = layoutInfo.rightbar ?? viewport * RIGHTBAR_DEFAULT_RATIO
  // Desktop reopen controls occupy the frame's shell.leading seat (macOS) or
  // the Windows caption row; neither platform keeps an icon rail.
  const darwin = document.documentElement.dataset.platform === 'darwin'
  const collapsedWidth = !sidebarOccupied || drawer || darwin || windowsTitlebar ? 0 : SIDEBAR_COLLAPSED
  // Opening on a narrow frame collapses the left sidebar. Eligibility must
  // include that space before the occupant's first shown report arrives.
  const normal = computeColumns(
    viewport, !layoutInfo.rightbarShown && narrow ? 0 : sidebarPreference, rightbarPreference, collapsedWidth, centeredSidebar,
  )
  const cols = computeColumns(
    viewport, drawer ? 0 : sidebarPreference, layoutInfo.rightbarTrack ? rightbarPreference : 0, collapsedWidth, centeredSidebar,
  )
  const colsRef = useRef(cols)
  colsRef.current = cols
  const rightbarWidth = useRef(normal.rightbar)
  rightbarWidth.current = normal.rightbar

  // The drag base is the rendered width captured at drag start (grabbing a
  // concession-clamped panel must not jump back to the stored preference);
  // it stays frozen for the whole gesture so dx deltas do not compound.
  const sidebarBase = useRef(0)
  const rightbarBase = useRef(0)
  // Track-level transitions pause for the whole gesture: eased tracks would
  // detach the column edge from the pointer (AppFrame.module.css).
  const [dragging, setDragging] = useState(false)
  // Animate discrete toggles only. A simultaneous viewport change indicates responsive collapse and
  // must track resizing immediately. Restart the fallback timer when another toggle interrupts.
  const [animating, setAnimating] = useState(0)
  const trackToggle = `${sidebarCollapsed}:${layoutInfo.rightbarTrack}:${centeredSidebar}`
  const previousToggle = useRef(trackToggle)
  const previousViewport = useRef(viewport)
  // Arm the transition before child layout effects measure the new column widths.
  const animateTracks = previousViewport.current === viewport && (animating > 0 || previousToggle.current !== trackToggle)
  useLayoutEffect(() => {
    const viewportChanged = previousViewport.current !== viewport
    previousViewport.current = viewport
    if (viewportChanged) {
      previousToggle.current = trackToggle
      setAnimating(0)
      return
    }
    if (previousToggle.current === trackToggle) return
    previousToggle.current = trackToggle
    setAnimating(token => token + 1)
  }, [trackToggle, viewport])
  useEffect(() => {
    if (animating === 0) return
    const frame = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (frame === null) return
    const settle = () => { setAnimating(0) }
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === frame && event.propertyName === 'grid-template-columns') settle()
    }
    frame.addEventListener('transitionend', onTransitionEnd)
    const timer = setTimeout(settle, 600)
    return () => {
      frame.removeEventListener('transitionend', onTransitionEnd)
      clearTimeout(timer)
    }
  }, [animating])
  const onDragEnd = useCallback(() => { setDragging(false) }, [])
  const onSidebarStart = useCallback(() => { sidebarBase.current = colsRef.current.sidebar; setDragging(true) }, [])
  const onSidebarDrag = useCallback((dx: number) => {
    actions.setSidebar(sidebarBase.current + dx)
  }, [actions])
  const onRightbarStart = useCallback(() => { rightbarBase.current = rightbarWidth.current; setDragging(true) }, [])
  const onRightbarDrag = useCallback((dx: number) => {
    actions.setRightbar(rightbarBase.current - dx)
  }, [actions])
  const swipeEnabled = sidebarOccupied && (sidebarCollapsed || drawerOpen)
  const centerRef = useRef<HTMLDivElement | null>(null)
  const sidebarColRef = useRef<HTMLDivElement | null>(null)
  const sidebarColRefCallback = useCallback((column: HTMLDivElement | null) => {
    sidebarColRef.current = column
    if (windowsTitlebar && sidebarCollapsed) markCollapsedCaption(column)
  }, [sidebarCollapsed, windowsTitlebar])
  // Drawer progress while the finger is down; null hands the position back to CSS.
  const [drawerSwipe, setDrawerSwipe] = useState<number | null>(null)
  const clearInstantSidebarTransition = useCallback(() => {
    setSidebarTransition(previous => previous.instant ? { ...previous, instant: false } : previous)
  }, [])
  const productTitle = process.env.DSH_CLIENT_TITLE ?? t('brand.localBuild')
  // The rendered template lets the grid solve the squeeze natively: the centre
  // declares its protected minimum and the right column bids up to the clamped
  // preference, so a window resize lands in the same layout pass as the frame
  // edge. The JS solve lags the viewport by a ResizeObserver + rAF frame; when
  // it priced the squeeze itself, the centre column absorbed each width change
  // whole and was corrected two frames later — visible jitter. cols keeps only
  // the discrete decisions (track present, collapse state) and the drag base.
  const rightbarMax = cols.rightbar === 0 ? 0 : clampWidth(rightbarPreference, RIGHTBAR_MIN, viewport * RIGHTBAR_MAX_RATIO)
  const sidebarWidth = drawer ? computeDrawerWidth(viewport, layoutInfo.sidebar || SIDEBAR_DEFAULT) : cols.sidebar
  useEffect(() => {
    if (!swipeEnabled) return
    const closing = drawerOpen
    const target = closing ? sidebarColRef.current : centerRef.current
    if (target === null) return
    let gesture: SwipeGesture | null = null
    const onTouchStart = (event: TouchEvent) => {
      if (gesture !== null || event.touches.length > 1) return
      const touch = event.changedTouches[0]
      if (touch === undefined) return
      gesture = {
        identifier: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        dragging: false,
        samples: [{ x: touch.clientX, at: performance.now() }],
      }
      if (drawer) clearInstantSidebarTransition()
    }
    const onTouchMove = (event: TouchEvent) => {
      const current = gesture
      if (current === null || !drawer) return
      const touch = Array.from(event.changedTouches).find(candidate => candidate.identifier === current.identifier)
      if (touch === undefined) return
      const dx = touch.clientX - current.startX
      const dy = touch.clientY - current.startY
      if (!current.dragging) {
        if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > SWIPE_SLOP) {
          gesture = null
          return
        }
        if (closing) {
          if (dx > SWIPE_SLOP && dx > Math.abs(dy)) {
            gesture = null
            return
          }
          if (-dx <= SWIPE_SLOP || -dx <= Math.abs(dy)) return
        } else {
          if (dx < -SWIPE_SLOP && -dx > Math.abs(dy)) {
            gesture = null
            return
          }
          if (dx <= SWIPE_SLOP || dx <= Math.abs(dy)) return
        }
        if (swipePansScroll(event.target, target, closing ? -1 : 1)) {
          gesture = null
          return
        }
        current.dragging = true
      }
      event.preventDefault()
      const now = performance.now()
      current.samples.push({ x: touch.clientX, at: now })
      while (current.samples.length > 2 && (current.samples[1]?.at ?? now) < now - SWIPE_VELOCITY_WINDOW_MS) {
        current.samples.shift()
      }
      const width = sidebarWidth
      if (width <= 0) return
      const progress = closing ? 1 + dx / width : dx / width
      setDrawerSwipe(Math.min(1, Math.max(0, progress)))
    }
    const onTouchEnd = (event: TouchEvent) => {
      const current = gesture
      if (current === null) return
      const touch = Array.from(event.changedTouches).find(candidate => candidate.identifier === current.identifier)
      if (touch === undefined) return
      gesture = null
      const dx = touch.clientX - current.startX
      const dy = touch.clientY - current.startY
      if (!drawer) {
        if (dx >= SWIPE_OPEN_DISTANCE && dx > Math.abs(dy)) actions.toggleSidebar()
        return
      }
      if (!current.dragging) return
      const width = sidebarWidth
      let progress = 0
      if (width > 0) {
        const ratio = closing ? 1 + dx / width : dx / width
        progress = Math.min(1, Math.max(0, ratio))
      }
      const now = performance.now()
      const last = current.samples.at(-1)
      const previous = current.samples.at(-2)
      const velocity = last !== undefined && previous !== undefined
        && now - last.at <= SWIPE_VELOCITY_WINDOW_MS && last.at > previous.at
        ? (last.x - previous.x) / (last.at - previous.at)
        : 0
      if (closing) {
        const close = velocity <= -SWIPE_FLING_VELOCITY
          || (velocity < SWIPE_FLING_VELOCITY && progress <= SWIPE_OPEN_FRACTION)
        if (close) actions.toggleSidebar()
      } else {
        const open = velocity >= SWIPE_FLING_VELOCITY
          || (velocity > -SWIPE_FLING_VELOCITY && progress >= SWIPE_OPEN_FRACTION)
        if (open) actions.toggleSidebar()
      }
      setDrawerSwipe(null)
    }
    const onTouchCancel = () => {
      if (gesture === null) return
      gesture = null
      setDrawerSwipe(null)
    }
    target.addEventListener('touchstart', onTouchStart)
    target.addEventListener('touchmove', onTouchMove, { passive: false })
    target.addEventListener('touchend', onTouchEnd)
    target.addEventListener('touchcancel', onTouchCancel)
    return () => {
      if (gesture !== null) setDrawerSwipe(null)
      gesture = null
      target.removeEventListener('touchstart', onTouchStart)
      target.removeEventListener('touchmove', onTouchMove)
      target.removeEventListener('touchend', onTouchEnd)
      target.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [actions, clearInstantSidebarTransition, drawer, drawerOpen, sidebarWidth, swipeEnabled])
  const sidebarAnimating = animateTracks && !dragging
  const sidebar = useMemo(() => renderSlot('sidebar', {
    collapsed: sidebarCollapsed,
    width: sidebarWidth,
    drawer,
    animating: sidebarAnimating,
  }), [renderSlot, sidebarCollapsed, sidebarWidth, drawer, sidebarAnimating])
  const main = useMemo(() => (
    <MainPanel usePanelInfo={usePanelInfo} renderSlot={renderSlot} />
  ), [usePanelInfo, renderSlot])
  const overlays = useMemo(() => renderSlot('shell.overlay', {}), [renderSlot])
  // The leading seat serves drawers and fully hidden macOS sidebars.
  // Windows native captions keep their controls in the caption row instead.
  // AppFrame.module.css reserves clearance for the seat's rendered controls.
  const leading = useMemo(() => renderSlot('shell.leading', {}), [renderSlot])
  const leadingMounted = drawer || darwin && sidebarCollapsed
  const sidebarSwipeStyle = drawerSwipe === null
    ? {}
    : { transform: `translateX(${(drawerSwipe - 1) * 100}%)`, visibility: 'visible' as const }
  let sidebarColStyle: (typeof sidebarSwipeStyle & { width: number }) | undefined
  if (drawer) sidebarColStyle = { width: sidebarWidth, ...sidebarSwipeStyle }

  return (
    <div
      ref={frameRef}
      className={css.frame}
      style={{
        gridTemplateColumns:
          `${cols.sidebar}px minmax(${cols.rightbar === 0 ? 0 : CENTER_MIN}px, 1fr) minmax(0px, ${rightbarMax}px)`,
      }}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      data-sidebar-drawer={drawer || undefined}
      data-sidebar-instant={drawer && sidebarCollapsed && sidebarTransition.instant || undefined}
      data-sidebar-swiping={drawerSwipe !== null || undefined}
      data-rightbar-collapsed={cols.rightbar === 0 || undefined}
      data-rightbar-fullscreen={layoutInfo.rightbarFullscreen || undefined}
      data-rightbar-instant={layoutInfo.rightbarInstant || undefined}
      data-dragging={dragging || undefined}
      data-animating={animateTracks || undefined}
    >
      <DocumentTitle
        productTitle={productTitle}
        useSessions={useSessions}
        usePanelInfo={usePanelInfo}
      />
      {drawer && <div className={css.drawerMask} data-sidebar-mask aria-hidden="true"
        style={drawerSwipe === null ? undefined : { opacity: drawerSwipe }}
        onClick={drawerOpen ? () => { actions.toggleSidebar() } : undefined} />}
      <div ref={sidebarColRefCallback} className={css.sidebarCol}
        style={sidebarColStyle}
        {...inertProps(drawer && sidebarCollapsed)}>
        {sidebar}
      </div>
      <>
        <CenterColumn
          inert={drawerOpen}
          columnRef={centerRef}
        >{main}</CenterColumn>
        <RightbarColumn inert={drawerOpen} windowsSidebarWidth={windowsTitlebar ? cols.sidebar : undefined}>
          {renderSlot('rightbar', { width: normal.rightbar, viewportWidth: viewport, canShow: normal.rightbar > 0 })}
        </RightbarColumn>
      </>
      <div className={css.bottomRow} data-shell-bottom {...inertProps(drawerOpen)}>
        {renderSlot('shell.bottom', {})}
      </div>
      <div className={css.overlayLayer} data-shell-overlay>
        {overlays}
      </div>
      {leadingMounted && (
        <div className={css.leadingSeat} data-shell-leading {...inertProps(drawerOpen)}>
          {leading}
        </div>
      )}
      {/* The collapsed rail is fixed-width: no resize handle while closed. */}
      {!drawer && !centeredSidebar && !sidebarCollapsed && <DragHandle side="sidebar" left={cols.sidebar} onStart={onSidebarStart} onDrag={onSidebarDrag} onEnd={onDragEnd} />}
      {layoutInfo.rightbarShown && !layoutInfo.rightbarFullscreen && normal.rightbar > 0 && (
        <DragHandle side="rightbar" left={viewport - normal.rightbar} onStart={onRightbarStart} onDrag={onRightbarDrag} onEnd={onDragEnd} />
      )}
    </div>
  )
}
