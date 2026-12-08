import type { InjectionKey, Ref } from 'vue'

/**
 * Where the split's second pane draws its address bar: AppShell's slot in the title bar row
 * while the panes sit side by side (the two bars level), null when stacked (the bar stays
 * above its own page, TabSplitPaneBody).
 */
export const SPLIT_PANE_BAR_SLOT_KEY: InjectionKey<Readonly<Ref<HTMLElement | null>>> = Symbol('splitPaneBarSlot')
