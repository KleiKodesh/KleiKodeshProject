<script setup lang="ts">
/**
 * A note typed where it stands (a footnote at its page's foot, an endnote after the text, a note in the notes pane): a
 * field laid exactly over the drawn note. It is not inside the page or the pane (every edit draws the note again, which
 * would take the caret with it); it follows the drawn note, with its look, when something may have moved it
 * (useWhenPlacesMove). A footnote's field grows upward from
 * the note's foot, the others downward, until the place laid out again has made the room. What is typed: useFastDocViewNoteField.
 * A page's header or footer is typed in the same way (`label`).
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { FastDocViewNoteEdit, FastDocViewSelectionCopy } from '@/webview-host/notebooksApi'
import { useFastDocViewNoteField, type NoteContent, type NoteRange } from './useFastDocViewNoteField'
import { useWhenPlacesMove } from './useWhenPlacesMove'

const props = defineProps<{
  content: NoteContent
  /** The drawn note now and the scrolling element it is in, null while it is not drawn. */
  drawn: () => { note: HTMLElement; view: HTMLElement } | null
  /** The page's id for the document's stylesheet. */
  rootId: string
  /** Where the note was clicked: the caret goes there (else to the text's end). */
  clickedAt: { x: number; y: number } | null
  prepareHtml: (html: string) => string
  send: (edits: FastDocViewNoteEdit[]) => Promise<boolean>
  copy: (range: NoteRange, shownFields: string[][]) => Promise<FastDocViewSelectionCopy>
  undo: (redo: boolean, steps: number) => Promise<NoteRange | null>
  /** Selected as it opens without a click (a header whose text an undo changed); none: the text's end. */
  selected?: NoteRange | null
  read: () => Promise<NoteContent | null>
  /** The note is being brought into view: it may take long, and is not missing meanwhile. */
  isRevealing: () => boolean
  /** No input now. */
  locked: boolean
  /** The page's find bar shows: its keys are the find's here too (useAppTitleBarShortcuts). */
  isFindShown?: boolean
  /** A header or footer: its name (FastDocViewHeaderControls draws it on the edge towards the text). */
  label?: string
}>()
const emit = defineEmits<{
  /** Esc, or the note is gone (an undo): back to the text. */
  close: []
  /** Page Up / Page Down in a header or footer. */
  page: [down: boolean, isSelecting: boolean]
  /** Typed into while it is not drawn: bring it into view. */
  reveal: []
  /** No drawn note found. */
  missing: []
  /** Typed, not sent yet; `composing`: an IME holds it. */
  typed: [composing: boolean]
  /** Ctrl+S. */
  save: []
  menu: [event: MouseEvent]
}>()

/** After a key the note is kept in view this long: its place is laid out again meanwhile and may move. */
const KEEP_IN_VIEW_MS = 1500
/** A page being drawn again takes its note out for some frames: the field stays shown over its place. */
const HIDE_AFTER_MS = 500
const GIVE_UP_MS = 5000

const hostWindow = useHostWindow()
const field = ref<HTMLElement | null>(null)
let keepInViewUntil = 0

const model = useFastDocViewNoteField({
  field,
  content: props.content,
  selected: props.selected,
  prepareHtml: (html) => props.prepareHtml(html),
  send: (edits) => props.send(edits),
  copy: (range, shownFields) => props.copy(range, shownFields),
  undo: (redo, steps) => props.undo(redo, steps),
  read: () => props.read(),
  gone: () => emit('close'),
  changed: () => {
    syncMark()
    keepInViewUntil = Date.now() + KEEP_IN_VIEW_MS
    if (isPlacedOnce && !isDrawn.value) emit('reveal')
    places.look()
  },
})
defineExpose({ model, element: field })

interface FieldPlace {
  view: { left: number; top: number; width: number; height: number }
  left: number; edge: number; width: number; minHeight: number; scale: number
}
const place = shallowRef<FieldPlace | null>(null)
const isDrawn = ref(true)
const isInPane = ref(false)
/** A footnote: its foot stays, the field grows upward. */
const growsUp = ref(false)
const look = shallowRef<Record<string, string>>({})
let markText: string | null = null
let lookedAt = ''
let lookedAtNote: HTMLElement | null = null
const drawnView = shallowRef<HTMLElement | null>(null)
// its scroll bar dragged: the view is the user's
useEventListener(drawnView, 'pointerdown', () => { keepInViewUntil = 0 })

/** The number the page drew (a page may number its notes anew), in the field's own copy. */
function syncMark(): void {
  const mark = field.value?.querySelector('.note-mark')
  if (mark && markText && mark.textContent !== markText) mark.textContent = markText
  // a header's page number, date, ...: as its page shows them (none in the text the service counts: a field is one character)
  const drawn = fieldTexts()
  if (drawn) field.value?.querySelectorAll(FIELDS).forEach((one, index) => { if (drawn[index] !== undefined && one.textContent !== drawn[index]) one.textContent = drawn[index]! })
}
const FIELDS = '.field-page-placeholder[data-field]'
const fieldTexts = () => props.label && lookedAtNote ? [...lookedAtNote.querySelectorAll(FIELDS)].map((one) => one.textContent ?? '') : null

function readLook(note: HTMLElement): void {
  const style = hostWindow.getComputedStyle(note)
  let paper: string | null = null
  for (let at: Element | null = note; at && !paper; at = at.parentElement) {
    const background = hostWindow.getComputedStyle(at).backgroundColor
    if (background !== 'transparent' && !/^rgba\(.*, 0\)$/.test(background)) paper = background
  }
  // the line height as the stylesheet gives it, a share of each paragraph's own size
  const lineHeight = Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize)
  look.value = {
    fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, color: style.color, direction: style.direction,
    textAlign: style.textAlign, lineHeight: Number.isFinite(lineHeight) ? String(lineHeight) : 'normal', backgroundColor: paper ?? 'var(--bg-primary)',
  }
  markText = note.querySelector('.note-mark')?.textContent ?? null
  syncMark()
}

/** The row of a note that runs on beside its label in the pane (an inline box: no ResizeObserver tells of it), else null. */
const rowOf = (note: HTMLElement) => note.matches('.note-body') && hostWindow.getComputedStyle(note).display === 'inline' ? note.parentElement : null

/** The drawn note's box: of one cut between pages its first part, of one beside its label in the pane the whole row's text. */
function boxOf(note: HTMLElement): { rect: DOMRect; scale: number } {
  const page = note.closest<HTMLElement>('.paged-page')
  const scale = page && page.offsetWidth > 0 ? page.getBoundingClientRect().width / page.offsetWidth : 1
  if (note.matches('.paged-note')) {
    const own = note.getBoundingClientRect(), shown = (note.closest<HTMLElement>('.paged-note-part') ?? note).getBoundingClientRect()
    return { rect: new DOMRect(own.left, shown.top, own.width, shown.height), scale }
  }
  const row = rowOf(note)
  if (row) {
    const rect = row.getBoundingClientRect(), style = hostWindow.getComputedStyle(row)
    const left = Number.parseFloat(style.paddingLeft), top = Number.parseFloat(style.paddingTop)
    return { rect: new DOMRect(rect.left + left, rect.top + top, rect.width - left - Number.parseFloat(style.paddingRight), rect.height - top - Number.parseFloat(style.paddingBottom)), scale }
  }
  return { rect: note.getClientRects()[0] ?? note.getBoundingClientRect(), scale }
}

let missingSince = 0
let isPlacedOnce = false
const places = useWhenPlacesMove(follow)
// drawn in another element, or its list read again
watch(() => props.drawn()?.note, () => places.look(), { flush: 'post' })
/** Puts the field over the note; true: to look again in the next frame (it moves, or it is not drawn yet). */
function follow(): boolean {
  const drawn = props.drawn()
  const box = drawn && boxOf(drawn.note)
  if (!drawn || !box || box.rect.width === 0) {
    places.watchForDrawing(drawn && (rowOf(drawn.note) ?? drawn.note))
    const now = Date.now()
    missingSince ||= now
    if (now - missingSince > HIDE_AFTER_MS && isDrawn.value) {
      isDrawn.value = false
      // taken away under the caret (an undo, the list read again): brought back
      if (isPlacedOnce && hostWindow.document.activeElement === field.value && Date.now() < keepInViewUntil) emit('reveal')
    }
    if (!isPlacedOnce && props.isRevealing()) missingSince = now
    if (!isPlacedOnce && now - missingSince > GIVE_UP_MS) {
      emit('missing')
      return false
    }
    return isDrawn.value || !isPlacedOnce
  }
  missingSince = 0
  if (drawnView.value !== drawn.view) drawnView.value = drawn.view
  isDrawn.value = true
  const { note } = drawn, { rect, scale } = box
  // the note, its view, and what the view scrolls (a picture above it loaded makes that longer)
  places.watchThese([rowOf(note) ?? note, drawn.view, ...drawn.view.children], drawn.view)
  // drawn anew, or its size or colours changed in place (the pane's zoom, the theme)
  const style = hostWindow.getComputedStyle(note)
  const looks = `${style.fontSize} ${style.color} ${style.fontFamily} ${hostWindow.getComputedStyle(drawn.view).backgroundColor}`
  if (note !== lookedAtNote || looks !== lookedAt) {
    lookedAtNote = note
    lookedAt = looks
    growsUp.value = note.matches('.paged-note, .paged-page-footer')
    isInPane.value = note.matches('.note-body')
    readLook(note)
  }
  const view = drawn.view.getBoundingClientRect()
  const next: FieldPlace = {
    view: { left: view.left, top: view.top, width: view.width, height: view.height },
    left: rect.left - view.left, edge: (growsUp.value ? rect.bottom : rect.top) - view.top, width: rect.width / scale, minHeight: rect.height / scale, scale,
  }
  const isMoved = JSON.stringify(next) !== JSON.stringify(place.value)
  if (isMoved) place.value = next
  if (!isPlacedOnce) {
    isPlacedOnce = true
    // once the field stands there
    hostWindow.requestAnimationFrame(caretToStart)
  }
  // (moved: the field stands there only in the next frame, its caret is measured then)
  if (!isMoved && Date.now() < keepInViewUntil) keepInView(drawn.view, view)
  return isMoved
}

/** The caret's line in view (a long note does not fit whole); the note itself while it has no caret. */
function keepInView(view: HTMLElement, viewRect: DOMRect): void {
  const selection = hostWindow.getSelection()
  const focusNode = selection?.focusNode ?? null
  const line = selection?.rangeCount && focusNode && field.value?.contains(focusNode)
    ? selection.getRangeAt(0).getClientRects()[0] ?? (focusNode.nodeType === Node.ELEMENT_NODE ? focusNode as Element : focusNode.parentElement)?.getBoundingClientRect() : null
  const rect = line ?? field.value?.getBoundingClientRect()
  if (!rect || rect.height === 0) return
  if (rect.bottom > viewRect.bottom - 8) view.scrollTop += rect.bottom - viewRect.bottom + 8
  else if (rect.top < viewRect.top + 8) view.scrollTop -= viewRect.top - rect.top + 8
}

/** The first caret where the note was clicked; else it is at the text's end already. */
let isStartDue = true
function caretToStart(): void {
  if (!isStartDue || !props.clickedAt || !field.value) return
  isStartDue = false
  // the focus went elsewhere meanwhile (the find bar): not taken back
  const active = hostWindow.document.activeElement
  if (active && active !== hostWindow.document.body && active !== field.value) return
  const at = hostWindow.document.caretRangeFromPoint?.(props.clickedAt.x, props.clickedAt.y)
  const clicked = at && model.placeOf(at.startContainer, at.startOffset)
  if (clicked) model.focus([clicked, clicked])
}

// a key pressed before that frame acts where the click was, and what it selects is not taken back by it
useEventListener(field, 'keydown', () => {
  if (isPlacedOnce) caretToStart()
  isStartDue = false
}, { capture: true })
useEventListener(field, 'keydown', (event: KeyboardEvent) => {
  if (event.isComposing) return
  if (props.label && (event.key === 'PageUp' || event.key === 'PageDown') && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault()
    event.stopPropagation()
    emit('page', event.key === 'PageDown', event.shiftKey)
    return
  }
  const isSave = (event.ctrlKey || event.metaKey) && !event.altKey && event.code === 'KeyS'
  if (event.key !== 'Escape' && !isSave) return
  event.preventDefault()
  event.stopPropagation()
  if (isSave) emit('save')
  else emit('close')
})
/** The field lies over the page: the wheel is the page's (its scroll, and Ctrl+wheel's zoom). */
function onWheel(event: WheelEvent): void {
  const view = props.drawn()?.view
  if (!view) return
  event.preventDefault()
  keepInViewUntil = 0
  if (!view.dispatchEvent(new WheelEvent('wheel', event)) || event.ctrlKey) return
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1
  view.scrollBy(event.deltaX * unit, event.deltaY * unit)
}

const viewStyle = computed(() => {
  const view = place.value?.view
  return view ? { left: `${view.left}px`, top: `${view.top}px`, width: `${view.width}px`, height: `${view.height}px` } : { left: '0', top: '0', width: '0', height: '0' }
})
const boxStyle = computed(() => {
  const at = place.value
  return at ? {
    left: `${at.left}px`, top: `${at.edge}px`, width: `${at.width}px`, minHeight: `${at.minHeight}px`,
    transform: `scale(${at.scale})${growsUp.value ? ' translateY(-100%)' : ''}`, backgroundColor: look.value.backgroundColor,
  } : {}
})
const fieldStyle = computed(() => {
  const { backgroundColor: _paper, ...font } = look.value
  return font
})

onMounted(() => {
  model.draw()
  model.focus()
  places.look()
})
onBeforeUnmount(() => {
  void model.sendNow()
})
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div class="inline-note-view" :style="viewStyle" :inert="locked" :data-doc-find-shown="isFindShown || undefined">
      <div class="inline-note" :class="{ 'inline-note--away': !isDrawn || !place, 'inline-note--pane': isInPane, 'inline-note--story': label }" :style="boxStyle" :data-fast-doc-view-root="rootId">
        <div
          ref="field"
          class="inline-note-text word-document"
          contenteditable="true"
          spellcheck="false"
          role="textbox"
          aria-multiline="true"
          :style="fieldStyle"
          :aria-label="label ?? $t('fastDocView.noteEditor.label')"
          @blur="model.sendNow()"
          @input="emit('typed', ($event as InputEvent).isComposing)"
          @compositionend="emit('typed', false)"
          @wheel="onWheel"
          @contextmenu.prevent="emit('menu', $event)"
        />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* exactly over the pages or the pane: a note scrolled out is cut at their edge, never over the bars */
.inline-note-view {
  position: fixed;
  overflow: clip;
  pointer-events: none;
  z-index: 1;
}
.inline-note {
  position: absolute;
  transform-origin: 0 0;
  pointer-events: auto;
}
/* what the text runs through (a watermark) stays the page's */
.inline-note--story .inline-note-text :deep([style*='--text-through:']) { display: none; }
/* its page is not drawn (scrolled far away): it keeps the focus, unseen */
.inline-note--away {
  opacity: 0;
  pointer-events: none;
}
.inline-note-text {
  display: flow-root;
  outline: none;
  overflow-wrap: anywhere;
}
.inline-note-text :deep(*) {
  white-space: pre-wrap;
}
/* the notes pane's own look (FastDocViewNotesPane .note-body): its font and size for every run, bold and italic kept */
.inline-note--pane .inline-note-text :deep(*) {
  font-family: inherit !important;
  font-size: inherit !important;
  line-height: inherit !important;
}
.inline-note--pane .inline-note-text :deep(p) {
  margin-block: 0;
}
.inline-note--pane .inline-note-text :deep([style*='vertical-align:super']),
.inline-note--pane .inline-note-text :deep([style*='vertical-align:sub']),
.inline-note--pane .inline-note-text :deep(sup),
.inline-note--pane .inline-note-text :deep(sub) {
  font-size: smaller !important;
}
.inline-note--pane .inline-note-text :deep(:has(> .note-mark)) {
  vertical-align: baseline !important;
  font-size: inherit !important;
}
.inline-note--pane .inline-note-text :deep(.note-mark) {
  font-weight: normal !important;
  font-size: 0.7em !important;
  line-height: 0 !important;
  vertical-align: super;
  margin-inline-end: 4px;
  padding: 0 1px;
  color: var(--accent-color);
}
</style>
