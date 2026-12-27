import { ref, shallowReactive } from 'vue'

/**
 * The service banner is drawn by whichever window has the focus (WindowOverlays.vue): its "dismissed" state
 * lives here, shared by every window's copy, so closing it once keeps it closed when the focus moves.
 */
export const serviceBannerDismissed = ref(false)

/**
 * The banner's row in each window's shell, between the title bar and the page, by the window's key: it moves the page down and covers nothing
 * (VS Code: layout.ts createGridDescriptor, the banner part's own row under the title bar).
 */
export const serviceBannerRows = shallowReactive(new Map<string, HTMLElement>())
