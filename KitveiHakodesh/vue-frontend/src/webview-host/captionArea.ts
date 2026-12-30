import { computed, reactive, type ComputedRef } from 'vue'
import { getCaptionAreas, hasNativeChromeTabs, type CaptionArea } from './bridge'
import { useDevicePixelRatio } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { onWebviewEvent } from './seforimDb'
import { logged } from '@/utils/errorLog'

/**
 * Each app window's caption-button corner, for the page-drawn tab strip (AppTabStrip):
 * the window paints min / max / close there itself, so the strip leaves it free.
 * The host pushes a window's corner whenever it changes (size, DPI, docked compact
 * caption, maximize); a page that loads after the windows asks for all of them once.
 * Kept as the host reports them: device pixels.
 */
const areas = reactive(new Map<string, CaptionArea>())
let started = false

function start(): void {
  if (started || !hasNativeChromeTabs) return
  started = true
  onWebviewEvent((msg) => {
    if (msg.event !== 'captionArea') return
    const area = msg as unknown as CaptionArea
    areas.set(area.windowKey ?? '', area)
  })
  getCaptionAreas()
    .then((list) => {
      // A push that arrived meanwhile is newer than this answer: keep it.
      for (const area of list) if (!areas.has(area.windowKey)) areas.set(area.windowKey, area)
    })
    .catch(logged('captionArea: captionAreas'))
}

/** Until the host reports: four caption buttons of 46px, 32px high (FluentChromeTabs' defaults). */
const FALLBACK: CaptionArea = { windowKey: '', width: 4 * 46, height: 32, maximized: false, onLeft: false }

/**
 * True while window <windowKey> is in full screen: the host hides its title bar then and reports an
 * empty corner (FluentChromeTabsForm.CaptionButtonsBounds). Its real state, unlike comparing the
 * page size with the screen, which a maximized window under an auto-hidden taskbar also matches.
 */
export function isCaptionHidden(windowKey: string): boolean {
  start()
  const area = areas.get(windowKey)
  return !!area && area.height <= 0
}

/** Window <windowKey>'s caption-button corner (CSS px of the caller's window), live: also when its zoom or screen changes. Call during setup. */
export function useCaptionArea(windowKey: string): ComputedRef<CaptionArea> {
  start()
  const { pixelRatio } = useDevicePixelRatio({ window: useHostWindow() })
  return computed(() => {
    // Word's pane and the dev browser have no title bar, so no corner to leave free.
    if (!hasNativeChromeTabs) return { ...FALLBACK, windowKey, width: 0 }
    const area = areas.get(windowKey)
    if (!area) return { ...FALLBACK, windowKey }
    const ratio = pixelRatio.value || 1
    return { ...area, width: area.width / ratio, height: area.height / ratio }
  })
}
