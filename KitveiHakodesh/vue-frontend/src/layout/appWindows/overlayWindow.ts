import { ref } from 'vue'

/**
 * The window that shows the one-at-a-time overlays (setup wizard, own-library offer) while one is up.
 * It is chosen when the overlay appears and stays until the overlay is gone or that window closes: moving the
 * focus to another window must not move a wizard that is half done (it would start again).
 */
export const overlayWindowKey = ref<string | null>(null)
