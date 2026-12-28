import type { Component } from 'vue'

/**
 * One card in the home page's single "suggested" collection. Every source —
 * recent documents, frequent folders, today's learning, the navigation
 * destinations — is mapped to this shape, so HomeSuggestionCard.vue renders them
 * all the same way.
 */
export interface HomeSuggestionCard {
  key: string
  title: string
  /** Muted second line: where the card leads (category › book › TOC, a folder path…). */
  path: string
  /** Replaces the shortened path on the second line (a book's author, then its categories). */
  info?: string
  /** One more line in the tooltip only (never on the card): e.g. the extra library a book comes from. */
  tooltipExtra?: string
  /** Replaces the whole tooltip: a card that opens nothing (UserSpace's "Add folder"). */
  tooltip?: string
  icon: Component
  color?: string
  open: (openInNewTab: boolean) => void
  /** Buttons of the card's own beside pin/remove (a computer file: copy path, show in Explorer, open in its program). */
  extraActions?: { key: string; title: string; icon: Component; run: () => void }[]
  /** A remove-only action (no pin), e.g. a UserSpace root. Called at once, no exit
   *  animation: the caller may still ask to confirm. */
  remove?: () => void
  /** The remove action's tooltip when it is not the generic "remove" (e.g. "Remove from the user space"). */
  removeTitle?: string
  /** A drag handle beside remove (UserSpace roots): its tooltip and its drag events. */
  move?: { title: string; events: Record<string, (e: never) => void> }
  /** Present only on history cards — they can be pinned and removed. */
  pinning?: {
    pinned: boolean
    togglePin: () => void
    remove: () => void
  }
}
