import { inject, provide, type InjectionKey } from 'vue'

/**
 * Page density: a page drawn somewhere cramped (the rail's side panel) is "compact" - the
 * same page, tighter spacing. CSS reads the spacing tokens instead (--page-bar-padding,
 * --page-gutter, set where the density is decided); this is for the few spacings computed
 * in script, like the card grid's side padding.
 */
const COMPACT_PAGE_KEY: InjectionKey<boolean> = Symbol('compactPage')

/** Marks every page drawn below the caller as compact. */
export function provideCompactPage(): void {
  provide(COMPACT_PAGE_KEY, true)
}

export function useIsCompactPage(): boolean {
  return inject(COMPACT_PAGE_KEY, false)
}

/** The page's side gutter in px - the script twin of the --page-gutter token. */
export const PAGE_GUTTER_PX = 12
export const COMPACT_PAGE_GUTTER_PX = 6

export function usePageGutterPx(normal = PAGE_GUTTER_PX): number {
  return useIsCompactPage() ? COMPACT_PAGE_GUTTER_PX : normal
}
