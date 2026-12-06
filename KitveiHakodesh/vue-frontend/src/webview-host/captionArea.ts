import { computed, reactive, type ComputedRef } from 'vue'
import { getCaptionAreas, hasNativeChromeTabs, type CaptionArea } from './bridge'
import { onWebviewEvent } from './seforimDb'
import { logged } from '@/utils/errorLog'

/**
 * Each app window's caption-button corner, for the page-drawn tab strip (AppTabStrip):
 * the window paints min / max / close there itself, so the strip leaves it free.
 * The host pushes a window's corner whenever it changes (size, DPI, docked compact
 * caption, maximize); a page that loads after the windows asks for all of them once.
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

/** Window <windowKey>'s caption-button corner (CSS px), live. */
export function useCaptionArea(windowKey: string): ComputedRef<CaptionArea> {
  start()
  return computed(() => areas.get(windowKey) ?? { ...FALLBACK, windowKey })
}
