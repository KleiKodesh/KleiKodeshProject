<script setup lang="ts">
/**
 * The commentary header's commentator picker: a box showing the current commentator that you
 * can type in, over the app's own dropdown list of all this line's commentators: what is typed
 * sorts the list by relevance (best first, nothing hidden). Type, arrows, Enter, a click - drawn
 * by the app, in the window it sits in, attached to the box (it follows it when the layout moves).
 */
import { computed, nextTick, ref, watch } from 'vue'
import { IconChevronDown20Regular } from '@iconify-prerendered/vue-fluent'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useHostBoundingUpdates, useHostResizeObserver } from '@/composables/useHostResizeObserver'
import { normalize } from '@/utils/normalizeText'
import type { CommentaryGroup } from './useCommentary'
import { displayCommentaryLabel } from './commentaryLabelDisplay'

const props = defineProps<{
  groups: CommentaryGroup[]
  /** The current commentator's index in `groups` (-1: none). */
  activeIndex: number
  /** Loads every commentator's name: the list shows them all, and they load lazily with the text. */
  loadNames?: () => Promise<void>
}>()
const emit = defineEmits<{ pick: [index: number] }>()

const hostWindow = useHostWindow()
const wrapperRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const query = ref('')
const isOpen = ref(false)
const highlighted = ref(-1)

const label = (g: CommentaryGroup) => g.path || g.bookTitle
/** The list has room for the book's whole title, "על" included. */
const titleOf = (g: CommentaryGroup) => g.fullTitle || g.bookTitle || label(g)
/** The book's place, like the filter list's rows: section · subsection (a repeated name once). */
function sectionPath(g: CommentaryGroup): string {
  const section = g.sectionLabel ?? ''
  const sub = g.subSectionLabel && g.subSectionLabel !== section ? g.subSectionLabel : ''
  return [section, sub].filter(Boolean).map(displayCommentaryLabel).join(' · ')
}
/** The current commentator's title: the box's placeholder and tooltip. */
const activeTitle = computed(() => props.groups[props.activeIndex]?.bookTitle ?? '')

/** Edit distance (Levenshtein) between two words: two rows of the classic table. */
function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    previous = current
  }
  return previous[b.length]!
}
const words = (text: string) => normalize(text).split(/[\s·\-,]+/).filter(Boolean)
/**
 * A typed word against a word of the path: the closer of the whole word (a complete word, a typo
 * or another spelling - "רשבם" is 2 edits from "רשי") and its start (half-typed text costs nothing).
 */
const wordDistance = (typed: string, word: string) => Math.min(levenshtein(typed, word), levenshtein(typed, word.slice(0, typed.length)))

interface Rank { cost: number; sharedStart: number; atNameStart: number; coverage: number }
/** Letters two words share at their start. */
function commonPrefix(a: string, b: string): number {
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  return n
}
/** A word closest in the category or subcategory costs this more than one closest in the name. */
// Under one edit: an exact category match beats a name one typo away, an exact name beats both.
const CATEGORY_COST = 0.5
/** A word closest in the subcategory costs this more than one closest in the category. */
const SUBCATEGORY_EXTRA = 0.25
/** A word closest in the author's name ("רמבם" -> משנה תורה) costs this more than one in the book's name. */
const AUTHOR_COST = 0.25

/**
 * How similar what is typed is to a commentator - no cut-off, everyone is ranked: each typed word
 * takes its smallest wordDistance to a word of the name (or of its author, plus AUTHOR_COST), or to a word of its category /
 * subcategory plus CATEGORY_COST; summed. Lower first; then the first typed word closest to the
 * name's first word; then more of the name covered.
 */
function rank(typed: string[], g: CommentaryGroup): Rank {
  const nameWords = words(titleOf(g))
  const section = g.sectionLabel ?? ''
  const sub = g.subSectionLabel && g.subSectionLabel !== section ? g.subSectionLabel : ''
  const sectionWords = words(section)
  const subWords = words(sub)
  const authorWords = words(g.authors ?? '')
  let cost = 0
  let matchedInName = false
  for (const word of typed) {
    // The author counts as the name (a little behind it): "רמבם" finds משנה תורה.
    const inName = Math.min(
      Math.min(Infinity, ...nameWords.map((w) => wordDistance(word, w))),
      Math.min(Infinity, ...authorWords.map((w) => wordDistance(word, w))) + AUTHOR_COST,
    )
    // The category before the subcategory: "מפרשים" is first the מפרשים category, then קשרים · מפרשים.
    const inCategory = Math.min(
      Math.min(Infinity, ...sectionWords.map((w) => wordDistance(word, w))) + CATEGORY_COST,
      Math.min(Infinity, ...subWords.map((w) => wordDistance(word, w))) + CATEGORY_COST + SUBCATEGORY_EXTRA,
    )
    if (inName <= inCategory) matchedInName = true
    cost += Math.min(inName, inCategory, word.length + CATEGORY_COST)
  }
  // Matched only in the category / subcategory (e.g. "מפרשים"): the name's own tie-breaks do not
  // apply - such ties keep the filter's order (ראשונים before אחרונים, ...).
  if (!matchedInName) return { cost, sharedStart: 0, atNameStart: 0, coverage: 0 }
  // Equal cost: the name sharing the longest start with what is typed wins ("רשבם": רשי over רמבן).
  const sharedStart = typed.reduce((sum, word) => sum + Math.max(0, ...nameWords.map((w) => commonPrefix(word, w))), 0)
  const first = nameWords[0]
  const atNameStart = first && typed[0] && wordDistance(typed[0], first) === Math.min(...nameWords.map((w) => wordDistance(typed[0]!, w))) ? 0 : 1
  const nameLength = nameWords.join('').length || 1
  const coverage = Math.min(1, typed.join('').length / nameLength)
  return { cost, sharedStart, atNameStart, coverage }
}

/**
 * Every commentator, always, the most relevant at the top: before typing, the current one;
 * once typing, by rank() (most similar first, the name above the category), ties in the list's
 * own order. The list opens at its top.
 */
const options = computed(() => {
  const typed = words(query.value)
  const all = props.groups.map((group, index) => ({ group, index }))
  if (!typed.length) {
    const current = all[props.activeIndex]
    return current ? [current, ...all.filter((o) => o !== current)] : all
  }
  const ranks = all.map((o) => rank(typed, o.group))
  return all
    .map((o, i) => ({ ...o, r: ranks[i]! }))
    .sort((a, b) => a.r.cost - b.r.cost || b.r.sharedStart - a.r.sharedStart || a.r.atNameStart - b.r.atNameStart || b.r.coverage - a.r.coverage || a.index - b.index)
    .map(({ group, index }) => ({ group, index }))
})

/** Until its name has loaded a commentator is not listed (an empty row helps no one). */
const named = computed(() => options.value.filter((o) => o.group.bookTitle || o.group.path))
// A new search puts the most relevant at the top: it is highlighted, and the list shows from the
// top. Only on typing - names arriving while the list is open (loadNames) keep the reader's place.
watch(query, () => {
  highlighted.value = named.value.length ? 0 : -1
  nextTick(() => listRef.value?.scrollTo({ top: 0 }))
})

function open() {
  if (isOpen.value) return
  isOpen.value = true
  props.loadNames?.().catch((error) => console.error('CommentaryCommentatorPicker: names', error))
  highlighted.value = named.value.length ? 0 : -1
  nextTick(place)
}
function close() {
  isOpen.value = false
  query.value = ''
}
function pick(index: number) {
  close()
  inputRef.value?.blur()
  emit('pick', index)
}

// Outside clicks close it; the box itself is part of it (its clicks type, open, close).
useDropdownClose(listRef, close, { ignore: [wrapperRef], fitToViewport: false })

function onKeydown(event: KeyboardEvent) {
  // Ctrl+F bubbles to the commentary's own key handler (the panel's search).
  if ((event.ctrlKey || event.metaKey) && event.code === 'KeyF') return
  const count = named.value.length
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!isOpen.value) { open(); return }
    if (!count) return
    const step = event.key === 'ArrowDown' ? 1 : -1
    highlighted.value = highlighted.value < 0 ? (step > 0 ? 0 : count - 1) : (highlighted.value + step + count) % count
    revealHighlighted()
  } else if (event.key === 'Enter') {
    // Only a shown list picks: Enter on the closed box does nothing (it re-picked the current one).
    if (!isOpen.value) return
    event.preventDefault()
    const option = named.value[highlighted.value]
    if (option) pick(option.index)
  } else if (event.key === 'Escape') {
    if (!isOpen.value) return
    event.preventDefault()
    event.stopPropagation()
    close()
  }
}
function onInput() {
  open()
}
function onChevron() {
  if (isOpen.value) close()
  else {
    open()
    inputRef.value?.focus()
  }
}
function revealHighlighted() {
  nextTick(() => listRef.value?.querySelector('.picker-option.highlighted')?.scrollIntoView({ block: 'nearest' }))
}

// ── Placement: under the box, right edges aligned, inside the window ─────────
const VIEWPORT_MARGIN = 8
/** A dropdown's size: at most 360px tall (it scrolls past that) and LIST_MAX_WIDTH wide (long names wrap). */
const LIST_MAX_WIDTH = 240
const LIST_MAX_HEIGHT = 360
const listPlace = ref({ top: 0, left: 0, maxHeight: 0 })
const listMaxWidth = ref(LIST_MAX_WIDTH)
function place() {
  const box = wrapperRef.value
  if (!box || !isOpen.value) return
  const rect = box.getBoundingClientRect()
  const viewportWidth = hostWindow.document.documentElement.clientWidth
  const viewportHeight = hostWindow.document.documentElement.clientHeight
  // Never wider than, nor outside, the commentary panel it belongs to (else the window).
  const panel = box.closest('.commentary-view')?.getBoundingClientRect()
  const minLeft = Math.max(VIEWPORT_MARGIN, (panel?.left ?? 0) + 4)
  const maxRight = Math.min(viewportWidth - VIEWPORT_MARGIN, (panel?.right ?? viewportWidth) - 4)
  const width = Math.min(listRef.value?.offsetWidth ?? 0, maxRight - minLeft)
  const left = Math.max(minLeft, Math.min(rect.right - width, maxRight - width))
  listMaxWidth.value = Math.max(0, maxRight - minLeft)
  // Under the whole title bar it sits in (CommentaryHeaderNav's .nav), not just under the box.
  const bar = box.closest('.nav')?.getBoundingClientRect()
  const top = (bar?.bottom ?? rect.bottom) + 2
  listPlace.value = { top, left, maxHeight: Math.max(80, Math.min(LIST_MAX_HEIGHT, viewportHeight - VIEWPORT_MARGIN - top)) }
}
useHostBoundingUpdates(wrapperRef, place)
useHostResizeObserver(listRef, place)
const listStyle = computed(() => ({
  top: `${listPlace.value.top}px`,
  left: `${listPlace.value.left}px`,
  maxHeight: `${listPlace.value.maxHeight}px`,
  minWidth: `${Math.min(wrapperRef.value?.offsetWidth ?? 0, listMaxWidth.value)}px`,
  maxWidth: `${Math.min(LIST_MAX_WIDTH, listMaxWidth.value)}px`,
}))
</script>

<template>
  <div ref="wrapperRef" class="picker" :class="{ open: isOpen }" :title="activeTitle || undefined">
    <input
      ref="inputRef"
      v-model="query"
      type="text"
      class="picker-input"
      role="combobox"
      :aria-expanded="isOpen"
      aria-autocomplete="list"
      :placeholder="activeTitle || $t('bookView.commentary.goToCommentator')"
      @click="open"
      @input="onInput"
      @keydown="onKeydown"
    />
    <button type="button" class="picker-chevron" tabindex="-1" :aria-label="$t('bookView.commentary.goToCommentator')" @mousedown.prevent @click="onChevron">
      <IconChevronDown20Regular />
    </button>

    <Teleport :to="hostWindow.document.body">
      <div v-if="isOpen" ref="listRef" class="commentator-picker-list" dir="rtl" role="listbox" :style="listStyle">
        <div
          v-for="(option, i) in named"
          :key="`${option.group.bookId}::${option.group.sectionLabel ?? ''}::${option.group.subSectionLabel ?? ''}`"
          class="picker-option"
          :class="{ highlighted: i === highlighted }"
          role="option"
          :aria-selected="i === highlighted"
          @mousedown.prevent
          @mouseenter="highlighted = i"
          @click="pick(option.index)"
        >
          <span class="picker-title">{{ titleOf(option.group) }}</span>
          <span v-if="sectionPath(option.group)" class="picker-path">{{ sectionPath(option.group) }}</span>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.picker {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}
.picker-input {
  /* As wide as its text (what is typed, else the current commentator), at least 70px. */
  field-sizing: content;
  /* Shrinks as a flex item (never a % of the wrapper, whose width is the box's own: that loop
     made it flicker while resizing). */
  flex: 0 1 auto;
  min-width: 70px;
  height: 20px;
  box-sizing: border-box;
  padding-inline: 6px 18px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: color-mix(in srgb, var(--hover-bg) 55%, transparent);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 11px;
  outline: none;
}
.picker.open .picker-input { border-color: var(--accent-color); }
.picker-input::placeholder {
  color: var(--text-secondary);
  white-space: nowrap;
}
.picker-chevron {
  position: absolute;
  inset-inline-end: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  padding: 0;
  border: none;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.picker-chevron svg { width: 12px; height: 12px; transition: transform 150ms; }
.picker.open .picker-chevron svg { transform: rotate(180deg); }
</style>

<style>
/* Unscoped: teleported to the host window's body. The app's dropdown look (AppSelect's list). */
.commentator-picker-list {
  position: fixed;
  z-index: 10000;
  overflow-y: auto;
  padding: 4px 0;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
  color: var(--text-primary);
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}
/* The commentary filter's book rows (CommentaryFilterList .book-row): title, and the section
   path under it in small secondary text. */
.commentator-picker-list .picker-option {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 26px;
  padding: 2px 8px;
  cursor: pointer;
}
.commentator-picker-list .picker-option.highlighted { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.commentator-picker-list .picker-title {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-primary);
  white-space: normal;
}
.commentator-picker-list .picker-path {
  font-size: 10px;
  color: var(--text-secondary);
  white-space: normal;
}
</style>
