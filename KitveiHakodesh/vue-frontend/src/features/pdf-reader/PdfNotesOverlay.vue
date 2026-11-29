<script setup lang="ts">
import ModalBackdrop from '@/components/ModalBackdrop.vue'
import { formatHebrewDateTime } from '@/utils/hebrewDateTime'
import { IconDelete16Regular, IconEdit16Regular } from '@iconify-prerendered/vue-fluent'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useEventListener, useTextareaAutosize } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { PdfNotes } from './usePdfNotes'

/**
 * A note's card (hover: its text; pinned by a click: with Edit / Delete) and the note box (write /
 * edit a note), beside the note's bubble on the page - both in book view's note bubble look
 * (BookViewNoteBubble): a small speech bubble whose arrow points at the note, a muted one-line
 * head (date only as its hover title) with a small delete button, the text in a box like the side
 * panel search bar. The box: Enter saves and closes (Shift+Enter = new line); Esc or a click
 * outside closes, saving what was typed (Esc cancels, nothing saved); an EMPTY note is never saved (closeBox drops it).
 * Drawn in the host window, fixed, re-placed as the pages scroll or zoom (notes.layoutTick).
 */
const props = defineProps<{ notes: PdfNotes; /** What the editing backdrop covers: the PDF reader. */ area?: HTMLElement | null }>()
const readerArea = computed(() => props.area ?? null)
const n = props.notes
const hostWindow = useHostWindow()
const { locale, t } = useI18n()
const dateFormat = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }))
/** The box's direction while empty: the app's language (Hebrew: right to left); typed text sets its own. */
const uiDir = () => (locale.value.startsWith('he') ? 'rtl' : 'ltr')

const ARROW = 7
const MARGIN = 8
type Place = { left: number; top: number; above: boolean; arrowX: number }
/** Where a bubble goes: centred below the note (above when there is no room), inside the window. */
function placeBy(key: string, width: number, height: number, last: Place | null): Place | null {
  void n.layoutTick.value
  const r = n.bubbleEl(key)?.getBoundingClientRect()
  if (!r) return last
  const vw = hostWindow.innerWidth
  const vh = hostWindow.innerHeight
  const center = (r.left + r.right) / 2
  const left = Math.max(MARGIN, Math.min(center - width / 2, vw - width - MARGIN))
  let top = r.bottom + ARROW + 2
  let above = false
  if (top + height > vh - MARGIN && r.top - ARROW - 2 - height >= MARGIN) {
    top = r.top - ARROW - 2 - height
    above = true
  }
  return { left, top, above, arrowX: Math.min(Math.max(14, center - left), width - 14) }
}
const placeStyle = (p: Place, width?: number) => ({
  left: `${p.left}px`,
  top: `${p.top}px`,
  '--arrow-x': `${p.arrowX}px`,
  ...(width ? { width: `${width}px` } : {}),
})
/** The note's author and Hebrew date, shown beside its delete button. */
function dateLine(note: { date: Date | null; author?: string } | null) {
  if (!note) return ''
  return [note.author, note.date ? formatHebrewDateTime(note.date, false) : null].filter(Boolean).join(' · ')
}
function dateTitle(note: { date: Date | null; author?: string } | null) {
  if (!note) return undefined
  const parts = [note.author, note.date ? dateFormat.value.format(note.date) : null].filter(Boolean)
  return parts.length ? parts.join(' · ') : undefined
}

// ---- card ----
const cardEl = ref<HTMLElement | null>(null)
const cardNote = computed(() => (n.card.value ? n.noteOf(n.card.value.key) : null))
const cardSize = ref({ width: 300, height: 60 })
const cardPos = computed(() => (n.card.value ? placeBy(n.card.value.key, cardSize.value.width, cardSize.value.height, null) : null))
watch(cardNote, async () => {
  await nextTick()
  const el = cardEl.value
  if (el) cardSize.value = { width: el.offsetWidth, height: el.offsetHeight }
})

// ---- box ----
const boxEl = ref<HTMLElement | null>(null)
const { textarea: input, input: text } = useTextareaAutosize({ input: '' })
let boxLast: Place | null = null
const BOX_WIDTH = 300
const boxHeight = ref(90)
const boxPos = computed(() => {
  if (!n.box.value) return (boxLast = null)
  return (boxLast = placeBy(n.box.value.key, BOX_WIDTH, boxHeight.value, boxLast))
})
const boxNote = computed(() => (n.box.value ? n.noteOf(n.box.value.key) : null))
const isNew = computed(() => !!n.box.value && !n.notes.value.some((x) => x.key === n.box.value!.key))
watch(n.box, async (b) => {
  if (!b) return
  text.value = n.noteOf(b.key)?.text ?? ''
  await nextTick()
  if (boxEl.value) boxHeight.value = boxEl.value.offsetHeight
  input.value?.focus()
  input.value?.setSelectionRange(text.value.length, text.value.length)
})
/** Close the box keeping what was typed (empty: closeBox drops the note). */
function save() {
  n.closeBox(text.value ?? '')
}
/** Enter saves and closes (Shift+Enter: a new line); Esc cancels - closes without saving what was
 *  typed (closeBox(): a new note is dropped, an existing one keeps its text). */
function onBoxKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    n.closeBox()
  } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    e.stopPropagation()
    save()
  }
}
function deleteFromBox() {
  const b = n.box.value
  if (!b) return
  if (isNew.value) return n.closeBox()
  n.closeBox()
  n.deleteNote(b.key)
}

// A click elsewhere: a pinned card closes; the box closes, saving (not on a bubble: that one opens its own).
useEventListener(hostWindow, 'pointerdown', (e: PointerEvent) => {
  const target = e.target as Element | null
  if (n.box.value) {
    if (!target?.closest('.kk-note-box')) save()
    return
  }
  if (!n.card.value?.pinned) return
  if (target?.closest('.kk-note-card, .kk-note-bubble')) return
  n.closeCard()
}, { capture: true })
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <!-- The editor is modal: a backdrop over the PDF reader while it is open - the PDF takes no clicks,
         and a click on the backdrop closes the editor (keeping what was typed; empty: dropped). -->
    <ModalBackdrop v-if="n.box.value" :area="readerArea" @dismiss="save()" />
    <div
      v-if="cardNote && cardPos && !n.box.value"
      ref="cardEl"
      class="kk-note-card note-bubble"
      :class="{ pinned: n.card.value?.pinned, above: cardPos.above }"
      role="tooltip"
      :style="placeStyle(cardPos)"
    >
      <div v-if="n.card.value?.pinned" class="note-bubble-head" :title="dateTitle(cardNote)">
        <span v-if="dateLine(cardNote)" class="note-bubble-date">{{ dateLine(cardNote) }}</span>
        <button type="button" class="head-button" :title="$t('pdfReader.notes.edit')" :aria-label="$t('pdfReader.notes.edit')" @click="n.openEdit(cardNote.key)">
          <IconEdit16Regular />
        </button>
        <button type="button" class="head-button delete" :title="$t('pdfReader.notes.delete')" :aria-label="$t('pdfReader.notes.delete')" @click="n.deleteNote(cardNote.key)">
          <IconDelete16Regular />
        </button>
      </div>
      <div class="text" dir="auto" :title="dateTitle(cardNote)">{{ cardNote.text }}</div>
    </div>
    <div
      v-if="n.box.value && boxPos"
      ref="boxEl"
      class="kk-note-box note-bubble"
      :class="{ above: boxPos.above }"
      role="dialog"
      :aria-label="isNew ? t('pdfReader.notes.add') : t('pdfReader.notes.edit')"
      :style="placeStyle(boxPos, BOX_WIDTH)"
      @keydown="onBoxKey"
    >
      <div class="note-bubble-head" :title="dateTitle(boxNote)">
        <span v-if="dateLine(boxNote)" class="note-bubble-date">{{ dateLine(boxNote) }}</span>
        <button type="button" class="head-button delete" :title="$t('pdfReader.notes.delete')" :aria-label="$t('pdfReader.notes.delete')" @click="deleteFromBox">
          <IconDelete16Regular />
        </button>
      </div>
      <textarea
        ref="input"
        v-model="text"
        class="note-textarea"
        :dir="text ? 'auto' : uiDir()"
        rows="2"
        :placeholder="$t('pdfReader.notes.placeholder')"
      />
    </div>
  </Teleport>
</template>

<style scoped>
/* The note's date (and author), small and muted, beside the delete button (the head has no
   title: the date takes the line, the buttons sit at its end). */
.note-bubble-date {
  margin-inline-end: auto;
  flex-shrink: 0;
  font-size: 10.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
/* Book view's note bubble (BookViewNoteBubble.vue). */
.note-bubble {
  position: fixed;
  z-index: 1000;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px;
  color: var(--text-primary);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
  font-size: 12px;
}
/* The arrow at the note (--arrow-x): up when the bubble is below it, down when above. */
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
.kk-note-card {
  max-width: 300px;
  min-width: 120px;
  pointer-events: none;
}
.kk-note-card.pinned {
  pointer-events: auto;
}

/* One muted line; small buttons at its end. */
.note-bubble-head {
  display: flex;
  align-items: center;
  /* The buttons at the line's end, with or without a date before them. */
  justify-content: flex-end;
  gap: 4px;
  padding-inline: 4px 0;
  min-height: 20px;
}
.note-bubble-meta {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.head-button {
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
.head-button svg {
  width: 14px;
  height: 14px;
}
.head-button:hover {
  color: var(--text-primary);
  background: var(--hover-bg);
}
.head-button.delete:hover {
  color: var(--status-danger);
  background: color-mix(in srgb, var(--status-danger) 10%, transparent);
}

.text {
  padding: 2px 6px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.45;
  max-height: 40vh;
  overflow: auto;
}

/* The note's box: the side panel search bar's look, growing with the text. */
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
