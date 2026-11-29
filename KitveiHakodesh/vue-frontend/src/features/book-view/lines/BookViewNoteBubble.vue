<script setup lang="ts">
import ModalBackdrop from '@/components/ModalBackdrop.vue'
/**
 * Editable note bubble, anchored to a note marker in the scroller.
 *
 * Positioning: the parent passes anchorRect (the marker's DOMRect relative to
 * the viewport). The bubble is Teleported to body and positioned with fixed
 * coordinates derived from anchorRect, flipped above the marker when too close
 * to the bottom. A small arrow points at the marker.
 *
 * Lifecycle:
 *   - Mounts and auto-focuses the text (cursor at the end).
 *   - The text area grows with its content (up to a cap, then scrolls).
 *   - Esc, Ctrl+Enter or the close button close the bubble.
 *   - Auto-saves (UPDATE_NOTE) on unmount — so closing the bubble for any
 *     reason (click-outside, scroll, navigation) persists the current text.
 *   - Delete button calls deleteNote() and emits 'deleted' so the parent can
 *     remove the note from its composable before unmounting.
 */
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useTextareaAutosize } from '@vueuse/core'
import { IconDelete16Regular } from '@iconify-prerendered/vue-fluent'
import { useI18n } from 'vue-i18n'
import { formatHebrewDateTime } from '@/utils/hebrewDateTime'
import { useDropdownClose } from '@/composables/useDropdownClose'
import type { Note } from './useBookViewNotes'

const props = defineProps<{
  note: Note
  anchorRect: DOMRect
  updateNote: (note: Note, text: string) => Promise<void>
  deleteNote: (note: Note) => Promise<void>
  /** Opened by hover: don't take focus until the user clicks in. */
  preview?: boolean
  /** What the editing backdrop covers: the book view (not the whole app). */
  backdropArea?: HTMLElement | null
  /** A note the "add note" tool just made: closed with no text (a click outside, Esc), it is
   *  DELETED - as an emptied bookmark name bubble drops the bookmark. */
  fresh?: boolean
}>()

const emit = defineEmits<{
  close: []
  deleted: []
}>()

const MARGIN = 8
const ARROW = 7
const MAX_WIDTH = 300

const bubbleRef = ref<HTMLElement | null>(null)
const isDeleting = ref(false)
const { textarea: textareaRef, input: noteText } = useTextareaAutosize({ input: props.note.note })

// Resolved position — updated after mount with real bubble dimensions
const resolvedTop = ref<number | null>(null)
const resolvedLeft = ref<number | null>(null)
const resolvedWidth = ref<number | null>(null)
const placedAbove = ref(false)
const arrowX = ref(0)

const hostWindow = useHostWindow()
/** The box's direction while empty: the app's language (Hebrew: right to left); typed text sets its own. */
const { locale: uiLocale } = useI18n()
const uiDir = () => (uiLocale.value.startsWith('he') ? 'rtl' : 'ltr')

function computePosition() {
  const bubbleWidth = Math.min(MAX_WIDTH, hostWindow.innerWidth - MARGIN * 2)
  const anchorCenter = (props.anchorRect.left + props.anchorRect.right) / 2

  // Center on the marker, then keep inside the window
  let left = anchorCenter - bubbleWidth / 2
  left = Math.min(Math.max(MARGIN, left), hostWindow.innerWidth - bubbleWidth - MARGIN)

  const bubbleHeight = bubbleRef.value?.offsetHeight ?? 220
  let top = props.anchorRect.bottom + ARROW + 2
  placedAbove.value = false
  if (top + bubbleHeight > hostWindow.innerHeight - MARGIN) {
    const above = props.anchorRect.top - bubbleHeight - ARROW - 2
    if (above >= MARGIN) {
      top = above
      placedAbove.value = true
    }
  }
  top = Math.max(MARGIN, top)

  resolvedTop.value = top
  resolvedLeft.value = left
  resolvedWidth.value = bubbleWidth
  arrowX.value = Math.min(Math.max(14, anchorCenter - left), bubbleWidth - 14)
}

// Initial style — rendered off-screen so we can measure before showing
const style = computed(() => {
  const width = resolvedWidth.value ?? Math.min(MAX_WIDTH, hostWindow.innerWidth - MARGIN * 2)
  if (resolvedTop.value === null) {
    return {
      position: 'fixed' as const,
      top: '-9999px',
      left: '-9999px',
      width: `${width}px`,
      zIndex: '9998',
      visibility: 'hidden' as const,
    }
  }
  return {
    position: 'fixed' as const,
    top: `${resolvedTop.value}px`,
    left: `${resolvedLeft.value}px`,
    width: `${width}px`,
    zIndex: '9998',
    '--arrow-x': `${arrowX.value}px`,
  }
})

// Hebrew date in letters + time, e.g. "<day> <month> <year>, 14:05"
const formatTimestamp = (ms: number) => formatHebrewDateTime(new Date(ms))

const isEdited = computed(() => props.note.updatedAt !== props.note.createdAt)

useDropdownClose(bubbleRef, () => {
  if (!isDeleting.value) emit('close')
})

/** Esc: cancelled - closes without saving what was typed (a new note is dropped). */
const cancelled = ref(false)
/** Enter saves the note and closes (Shift+Enter: a new line); Esc cancels. */
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') cancelled.value = true
  if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
  }
}

onMounted(() => {
  nextTick(async () => {
    computePosition()
    // A visibility:hidden element cannot take focus: wait for Vue to render the
    // bubble at its resolved (visible) position, then focus.
    await nextTick()
    const ta = textareaRef.value
    if (ta && !props.preview) {
      ta.focus()
      ta.setSelectionRange(ta.value.length, ta.value.length)
    }
  })
})

onBeforeUnmount(async () => {
  if (cancelled.value && !isDeleting.value) {
    // Esc: nothing typed is kept; a note that had no text yet (just made) is dropped.
    if (!props.note.note.trim()) await props.deleteNote(props.note)
    return
  }
  if (!props.preview && !isDeleting.value && !(noteText.value ?? '').trim()) {
    // Closed empty: an empty note is never kept (a hover preview the reader never typed in is
    // left alone).
    await props.deleteNote(props.note)
    return
  }
  if (!isDeleting.value && (noteText.value ?? '') !== props.note.note) {
    await props.updateNote(props.note, noteText.value ?? '')
  }
})

async function onDelete() {
  isDeleting.value = true
  await props.deleteNote(props.note)
  emit('deleted')
  emit('close')
}
</script>

<template>
  <!-- A clean speech bubble (as the side panel search bar's box): a small speech bubble pointing at
       the note - the dibbur hamatchil on top, the note's date and delete beside it, the note's box
       under it. -->
  <Teleport :to="hostWindow.document.body">
    <!-- Modal while editing (not a hover preview): a backdrop over the book view - the text takes no
         clicks, and a click on it closes the editor (keeping what was typed; empty: dropped). -->
    <ModalBackdrop v-if="!preview" :area="backdropArea" :z-index="9997" @dismiss="emit('close')" />
    <div
      dir="rtl"
      ref="bubbleRef"
      class="note-bubble"
      :class="{ above: placedAbove }"
      :style="style"
      @click.stop
      @keydown="onKeydown"
    >
      <div class="note-bubble-head">
        <span class="note-bubble-quote" :title="note.quote">{{ note.quote }}</span>
        <span
          class="note-bubble-date"
          :title="isEdited ? $t('bookView.note.updated', { time: formatTimestamp(note.updatedAt) }) : undefined"
        >{{ formatHebrewDateTime(new Date(isEdited ? note.updatedAt : note.createdAt), false) }}</span>
        <button class="delete-button" :title="$t('bookView.note.delete')" :aria-label="$t('bookView.note.delete')" @click="onDelete">
          <IconDelete16Regular />
        </button>
      </div>
      <textarea
        ref="textareaRef"
        v-model="noteText"
        class="note-textarea"
        :dir="noteText ? 'auto' : uiDir()"
        rows="2"
        :placeholder="$t('bookView.note.placeholder')"
      />
    </div>
  </Teleport>
</template>

<style scoped>

/* The note's date (and author), small and muted, beside the delete button. */
.note-bubble-date {
  flex-shrink: 0;
  font-size: 10.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.note-bubble {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
  direction: rtl;
  text-align: right;
}
/* The speech bubble's arrow at the note (--arrow-x): up when the bubble is below it, down when above. */
.note-bubble::before,
.note-bubble::after {
  content: '';
  position: absolute;
  left: var(--arrow-x, 50%);
  transform: translateX(-50%);
  border: 7px solid transparent;
}
.note-bubble::before {
  bottom: 100%;
  border-bottom-color: var(--border-color);
}
.note-bubble::after {
  bottom: calc(100% - 1px);
  border-bottom-color: var(--bg-primary);
}
.note-bubble.above::before {
  bottom: auto;
  top: 100%;
  border-bottom-color: transparent;
  border-top-color: var(--border-color);
}
.note-bubble.above::after {
  bottom: auto;
  top: calc(100% - 1px);
  border-bottom-color: transparent;
  border-top-color: var(--bg-primary);
}

/* The dibbur hamatchil: one muted line; delete at its end. */
.note-bubble-head {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-inline: 4px 0;
  min-height: 20px;
}
.note-bubble-quote {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.delete-button {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 9px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.delete-button svg {
  width: 14px;
  height: 14px;
}
.delete-button:hover {
  color: var(--status-danger);
  background: color-mix(in srgb, var(--status-danger) 10%, transparent);
}

/* The note's box: the side panel search bar's look (as the bookmark name box), growing with the text. */
.note-textarea {
  width: 100%;
  box-sizing: border-box;
  resize: none;
  padding: 4px 8px;
  font-family: inherit;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-primary);
  background: var(--hover-bg);
  border: 1px solid transparent;
  border-radius: 8px;
  outline: none;
  min-height: calc(1.45em * 2 + 10px);
  max-height: 40vh;
  overflow-y: auto;
}
.note-textarea::placeholder {
  color: var(--text-secondary);
}
</style>
