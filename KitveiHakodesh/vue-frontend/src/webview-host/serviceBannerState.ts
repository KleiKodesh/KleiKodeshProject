import { ref } from 'vue'

/**
 * The service banner is drawn by whichever window has the focus (WindowOverlays.vue): its "dismissed" state
 * lives here, shared by every window's copy, so closing it once keeps it closed when the focus moves.
 */
export const serviceBannerDismissed = ref(false)
