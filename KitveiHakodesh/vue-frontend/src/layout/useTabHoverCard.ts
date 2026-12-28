/**
 * When the tab strip's hover card shows, moves and hides: Chromium's TabHoverCardController
 * (chrome/browser/ui/views/tabs/hovercard/tab_hover_card_controller.cc), read 2026-12-29. The names in the
 * comments are its functions. Not taken: the memory-usage line and the wait for a background tab's live
 * picture (our background tabs are not drawn, so there is nothing to wait for).
 */
import { onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'

/** The strip's own tab widths (AppTabStrip.vue): pinned, and as wide as a tab gets. */
const PINNED_WIDTH = 36
const STANDARD_WIDTH = 240

/** GetShowDelay: 300 ms for the narrowest tab to 800 for a wide one (logarithmic), and 500 more at full width. */
export function hoverCardDelay(tabWidth: number): number {
  if (tabWidth <= PINNED_WIDTH) return 300
  const fraction = Math.log(tabWidth - PINNED_WIDTH + 1) / Math.log(STANDARD_WIDTH - PINNED_WIDTH + 1)
  return 300 + fraction * 500 + (tabWidth >= STANDARD_WIDTH ? 500 : 0)
}

/** ShouldShowImmediately: back on the strip this soon after leaving it, the card shows with no delay. */
const RESHOW_MS = 300
/** widget_fade_animator.h fade_out_duration_. */
const FADE_OUT_MS = 150
/** The strip's own slide of its tabs, and a frame or two more. */
const SLIDE_MS = 160

/** Why the card is asked for or hidden (HoverCardUpdateType). `strip`: the tabs or the strip changed. */
export type HoverCardCause = 'hover' | 'focus' | 'event' | 'selection' | 'strip'

export function useTabHoverCard(options: {
  hostWindow: HostWindow
  tabsEl: Ref<HTMLElement | null>
  tabElement: (id: string) => HTMLElement | null
  /** No card now (TargetTabIsValid): a tab is dragged, a menu or the tab list is open. */
  blocked: () => boolean
}) {
  const { hostWindow, tabsEl, tabElement, blocked } = options
  /** `leaving`: fading out; a tab hovered meanwhile takes the card over (CancelFadeOut). */
  const phase = ref<'none' | 'shown' | 'leaving'>('none')
  const cardTabId = ref<string | null>(null)
  const anchor = shallowRef({ left: 0, right: 0, bottom: 0 })
  const rtl = ref(false)
  /** False when it shows without delay: then it does not fade in either (ShowHoverCard). */
  const fadeIn = ref(true)
  let target: string | null = null
  let movingUntil = -Infinity
  let lastExit = -Infinity
  let showTimer = 0
  let leaveTimer = 0

  function place(id: string): boolean {
    const el = tabElement(id)
    if (!el) return false
    const { left, right, bottom } = el.getBoundingClientRect()
    anchor.value = { left, right, bottom }
    rtl.value = hostWindow.getComputedStyle(el).direction === 'rtl'
    cardTabId.value = id
    return true
  }

  function show(id: string, delayed: boolean) {
    if (phase.value !== 'none' || target !== id || blocked() || !place(id)) return
    fadeIn.value = delayed
    phase.value = 'shown'
  }

  function hide() {
    if (phase.value !== 'shown') return
    phase.value = 'leaving'
    leaveTimer = window.setTimeout(() => { phase.value = 'none' }, FADE_OUT_MS)
  }

  /** UpdateHoverCard: the card belongs on tab `id`, or (null) nowhere. */
  function update(id: string | null, cause: HoverCardCause) {
    // IsAnimatingInTabStrip: never on a tab that is still sliding. (A hover waits for its delay, longer than the slide.)
    const moving = performance.now() < movingUntil
    if (id !== null && (blocked() || (moving && cause === 'focus'))) id = null
    if (target !== id) window.clearTimeout(showTimer)
    const changed = target !== id
    target = id
    if (id === null) {
      if (phase.value === 'none') return
      if (cause === 'hover') lastExit = performance.now()
      hide()
      return
    }
    if (phase.value !== 'none' && !moving) {
      window.clearTimeout(leaveTimer)
      phase.value = place(id) ? 'shown' : 'none'
      return
    }
    const el = tabElement(id)
    if (!el) return
    if (!moving && (cause === 'focus' || performance.now() - lastExit <= RESHOW_MS)) {
      window.clearTimeout(showTimer)
      show(id, false)
    } else if (changed) {
      showTimer = window.setTimeout(() => show(id, true), hoverCardDelay(el.getBoundingClientRect().width))
    }
  }

  /** The tabs changed: they slide to their places (AppTabStrip.vue, 120 ms). */
  function tabsMoved() {
    movingUntil = performance.now() + SLIDE_MS
    update(null, 'strip')
  }

  /** The strip scrolled: a card on the focused tab (being scrolled into view) goes along, any other hides. */
  function scrolled() {
    const focused = cardTabId.value !== null && tabElement(cardTabId.value) === hostWindow.document.activeElement
    if (phase.value !== 'shown' || !focused || !place(cardTabId.value!)) update(null, 'strip')
  }

  watch(blocked, (now) => { if (now) update(null, 'strip') })

  // EventSniffer: while the card is up, a key or a press anywhere hides it - except keys moving along the strip.
  function onInput(event: Event) {
    if (phase.value !== 'shown') return
    if (event.type.startsWith('key')) {
      const key = (event as KeyboardEvent).key
      const inStrip = !!tabsEl.value?.contains(hostWindow.document.activeElement)
      if (inStrip && key !== 'Enter' && key !== 'Escape') return
    }
    update(null, 'event')
  }
  useEventListener(hostWindow, ['keydown', 'keyup', 'pointerdown', 'pointerup'], onInput, { capture: true, passive: true })
  // A press inside a frame (PDF, site) or another program never reaches this window: losing the focus does.
  useEventListener(hostWindow, 'blur', () => update(null, 'event'))

  onScopeDispose(() => {
    window.clearTimeout(showTimer)
    window.clearTimeout(leaveTimer)
  })

  return { phase, cardTabId, anchor, rtl, fadeIn, update, tabsMoved, scrolled }
}
