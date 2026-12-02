<script setup lang="ts">
/**
 * The info button at the end of a result header: on click it reads THIS book's details
 * from the library and shows them in a popup. Nothing is read until then, and nothing
 * is kept - every opening asks again.
 */
import { ref, computed, nextTick, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconInfo24Regular } from '@iconify-prerendered/vue-fluent'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { getBookMetadata } from '@/webview-host/seforimApi'
import { getDbPathInfo } from '@/webview-host/bridge'
import type { BookMetadataRow } from '@/webview-host/queries.types'
import { buildBookDetailsRows } from '@/features/book-view/bookDetailsRows'

const props = defineProps<{ bookId: number }>()

const { t } = useI18n()
const hostWindow = useHostWindow()

const button = ref<HTMLElement | null>(null)
const open = ref(false)
const metadata = ref<BookMetadataRow | null>(null)
const isLoading = ref(false)
const loadFailed = ref(false)
const position = ref({ top: 0, left: 0, width: 320, maxHeight: 0 })
let askId = 0

const POPUP_WIDTH = 320
const MARGIN = 8
const GAP = 4

const hideDescription = ref(false)
const rows = computed(() => buildBookDetailsRows(metadata.value, t, hideDescription.value))

async function load() {
  const id = ++askId
  const bookId = props.bookId
  metadata.value = null
  loadFailed.value = false
  isLoading.value = true
  try {
    // The DB path only decides whether the description shows; its failure must not fail the details.
    const [result, pathInfo] = await Promise.all([
      getBookMetadata(bookId),
      getDbPathInfo().catch(() => null),
    ])
    if (id !== askId) return
    hideDescription.value = /seforimapp/i.test(pathInfo?.path ?? '')
    metadata.value = result ?? null
  } catch (error) {
    console.error(`[FullTextSearchBookInfo] loading the details of book ${bookId} failed`, error)
    if (id === askId) loadFailed.value = true
  } finally {
    if (id === askId) {
      isLoading.value = false
      await nextTick()
      if (id === askId) place()
    }
  }
}

/**
 * Fits the popup to the viewport: as wide as it can be up to POPUP_WIDTH, kept inside
 * horizontally, on the side of the button with more room (below when it fits), and no taller
 * than that room - the rest scrolls. Runs on open and again once the content has arrived.
 */
function place() {
  const rect = button.value?.getBoundingClientRect()
  if (!rect) return
  const viewportWidth = hostWindow.innerWidth
  const viewportHeight = hostWindow.innerHeight
  const width = Math.min(POPUP_WIDTH, viewportWidth - 2 * MARGIN)
  const left = Math.min(Math.max(MARGIN, rect.left), viewportWidth - width - MARGIN)
  const contentHeight = popup.value?.scrollHeight ?? 0
  const roomBelow = viewportHeight - rect.bottom - GAP - MARGIN
  const roomAbove = rect.top - GAP - MARGIN
  const below = contentHeight <= roomBelow || roomBelow >= roomAbove
  const room = Math.max(0, below ? roomBelow : roomAbove)
  const height = contentHeight ? Math.min(contentHeight, room) : room
  const top = below ? rect.bottom + GAP : rect.top - GAP - height
  position.value = { top, left, width, maxHeight: room }
}

function show() {
  if (open.value) return
  place()
  open.value = true
  void load()
  void nextTick(place)
}

function hide() {
  open.value = false
  askId++
}

function onClick() {
  if (open.value) { hide(); return }
  show()
}

// Listening only while the popup is open: most rows never open one.
const whileOpen = () => (open.value ? hostWindow : undefined)
useEventListener(whileOpen, 'pointerdown', (event: PointerEvent) => {
  const target = event.target as Node | null
  if (target && (button.value?.contains(target) || popup.value?.contains(target))) return
  hide()
})
// The popup is fixed to the viewport, so a scroll (the list moving its row away) or a resize
// would leave it stranded: it closes instead.
useEventListener(whileOpen, 'scroll', (event: Event) => {
  if (popup.value && event.target instanceof Node && popup.value.contains(event.target)) return
  hide()
}, { capture: true, passive: true })
useEventListener(whileOpen, 'resize', hide)
useEventListener(whileOpen, 'keydown', (event: KeyboardEvent) => {
  if (event.key === 'Escape') hide()
})
// The list may reuse this component for another row.
watch(() => props.bookId, hide)

const popup = ref<HTMLElement | null>(null)

const message = computed(() => {
  if (loadFailed.value) return t('bookView.bookInfo.loadFailed')
  if (!isLoading.value && rows.value.length === 0) return t('bookView.bookInfo.empty')
  return ''
})
</script>

<template>
  <button
    ref="button"
    class="book-info-btn"
    :aria-label="t('bookView.bookInfo.title')"
    @click.stop="onClick"
  >
    <IconInfo24Regular />
  </button>
  <Teleport v-if="open" :to="hostWindow.document.body">
    <div
      ref="popup"
      class="book-info-popup"
      dir="rtl"
      :style="{ top: `${position.top}px`, left: `${position.left}px`, width: `${position.width}px`, maxHeight: `${position.maxHeight}px` }"
      @click.stop
    >
      <div v-if="isLoading" class="book-info-msg">…</div>
      <div v-else-if="message" class="book-info-msg">{{ message }}</div>
      <template v-else>
        <div v-for="row in rows" :key="row.label" class="book-info-row">
          <span class="book-info-label">{{ row.label }}</span>
          <span class="book-info-value">
            {{ row.value }}
            <template v-for="link in row.links ?? []" :key="link.text">
              <br /><span class="book-info-link">{{ link.text }}</span>
            </template>
          </span>
        </div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.book-info-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 2px;
  border-radius: 4px;
  opacity: 0.55;
  transition: color 120ms, opacity 120ms, background 120ms;
}
.book-info-btn:hover {
  background: var(--hover-bg);
  color: var(--accent-color);
  opacity: 1;
}
.book-info-btn svg {
  width: 1.1em;
  height: 1.1em;
  display: block;
  color: inherit;
}
.book-info-popup {
  position: fixed;
  z-index: 10000;
  box-sizing: border-box;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg-elevated, var(--bg-primary));
  color: var(--text-primary);
  border: 1px solid var(--border-color, rgba(128, 128, 128, 0.35));
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
  font-size: 13px;
  font-weight: 400;
  text-align: start;
  pointer-events: auto;
}
.book-info-row {
  display: flex;
  gap: 8px;
  padding: 2px 0;
}
.book-info-label {
  flex: 0 0 auto;
  min-width: 4.5em;
  color: var(--text-secondary);
}
.book-info-value {
  flex: 1;
  min-width: 0;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.book-info-link {
  direction: ltr;
  unicode-bidi: plaintext;
}
.book-info-msg {
  color: var(--text-secondary);
}
</style>
