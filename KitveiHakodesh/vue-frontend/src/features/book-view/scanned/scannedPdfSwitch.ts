import { inject, provide, type InjectionKey } from 'vue'
import type { ScannedPdfSource } from '../bookViewTypes'

/** Shows a scanned edition in the book view's own tab, in the text's place (BookViewPage). */
export type SwitchToScannedPdf = (source: ScannedPdfSource) => void

const KEY: InjectionKey<SwitchToScannedPdf> = Symbol('switchToScannedPdf')

/** The book view offers the switch to everything drawn inside it (its toolbar's editions list). */
export function provideScannedPdfSwitch(switchTo: SwitchToScannedPdf) {
  provide(KEY, switchTo)
}

/** The book view's switch, or null outside a book view. */
export function injectScannedPdfSwitch(): SwitchToScannedPdf | null {
  return inject(KEY, null)
}
