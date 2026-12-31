<script setup lang="ts">
import { ref, watch, computed, nextTick, type Component } from 'vue'
import {
  IconLayoutRowTwoFocusTop20Filled,
  IconLayoutRowTwoFocusBottom20Filled,
  IconLayoutColumnTwoFocusLeft20Filled,
  IconLayoutColumnTwoFocusRight20Filled,
  IconChevronUp20Regular,
  IconChevronDown20Regular,
  IconDismiss20Regular,
} from '@iconify-prerendered/vue-fluent'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useRecentSearches } from '@/composables/useRecentSearches'
import ReadingSearchRecentsDropdown from './ReadingSearchRecentsDropdown.vue'
import ReadingSearchOptions from './ReadingSearchOptions.vue'
import type { ReaderSearchOptions } from '@/composables/useReaderSearchOptions'
import { searchModeForSlot, slotForSearchMode } from './readingSearchModes'
import type { CommentarySlot, SearchMode } from './readingSearchModes'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = defineProps<{
  visible: boolean
  /** True: showing (or a mode change) leaves the focus where it is, e.g. in the side panel that opened the page. */
  keepFocus?: boolean
  toolbarPosition: 'top' | 'bottom' | 'right' | 'left'
  matchCount: number
  currentMatch: number
  /** True when either commentary panel is open — gates the mode button. */
  commentaryVisible: boolean
  /** The commentary panels currently open, in display order. */
  openCommentarySlots: CommentarySlot[]
  mode: SearchMode
  query?: string
  /** The input's placeholder while a panel is searched; the book view's "search the commentary" by default. */
  panelPlaceholder?: string
  /** A short note beside the count ("not found", "continued from the top"); none by default. */
  statusMessage?: string | null
  /** Shows `statusMessage` as a warning (nothing found). */
  statusDanger?: boolean
  /** Its own search history (recent searches); default: the book view's. */
  historyKey?: string
  /** The view's search options: shows the options button and its dropdown. */
  searchOptions?: ReaderSearchOptions
}>()
const emit = defineEmits<{
  close: []
  queryChange: [string]
  next: []
  prev: []
  modeChange: [SearchMode]
}>()

const inputRef = ref<HTMLInputElement | null>(null)
const searchMode = ref<SearchMode>(props.mode)

/**
 * Recent queries, through the same pair the full-text-search bar uses: the
 * `useRecentSearches` controller and the <RecentSearchesDropdown> popup. Its own storage
 * key, so it is its own list — searching inside a book and searching the whole library
 * are different intents.
 *
 * The key is a constant rather than anything per-tab, which is what makes the history
 * global: every book-view bar in the app builds a controller over this one key, so a
 * phrase searched in one book is offered in the next. Ten entries, LRU, persisted.
 *
 * `recents.query` IS the input's model, so `inputValue` keeps its old meaning and the
 * watchers below are unchanged.
 */
const recents = useRecentSearches({ key: props.historyKey ?? 'book-view-search', max: 10 })
const inputValue = recents.query
inputValue.value = props.query ?? ''

// One element, two owners: `inputRef` drives focusInput below, and the recents
// controller needs the same node for its own focus and outside-click handling.
function setInputEl(el: unknown) {
  inputRef.value = el instanceof HTMLInputElement ? el : null
  recents.setInput(el as Parameters<typeof recents.setInput>[0])
}

/**
 * Focus the field, and with `selectAll` also select what is in it so the next keystroke
 * replaces it rather than appending.
 *
 * Select-all is for a REOPEN, where the text is a query the user already ran and the
 * likely next move is a different search. It is deliberately NOT used when the bar stays
 * open and only its target changes (a mode switch, or re-picking the current mode): the
 * query is carried over verbatim there and may never have been searched at all, so
 * selecting it would put a half-typed term one keystroke from being wiped.
 *
 * select() goes after focus(): focusing places the caret and would collapse a selection
 * made beforehand.
 */
function focusInput({ selectAll = true }: { selectAll?: boolean } = {}) {
  const el = inputRef.value
  if (!el) return
  el.focus()
  if (selectAll) el.select()
}

/** A press anywhere in the bar or its options dropdown leaves the caret in the field; only another text field (the word distance,
 *  the replace row) takes the focus, to be typed in. */
function keepFieldFocus(event: MouseEvent) {
  const target = event.target as Element
  if (target.closest('input, textarea, select, .below-row')) return
  event.preventDefault()
  inputRef.value?.focus({ preventScroll: true })
}

watch(() => props.query, (q) => {
  const nextValue = q ?? ''
  if (nextValue !== inputValue.value) inputValue.value = nextValue
})
watch(() => props.mode, (m) => { if (searchMode.value !== m) searchMode.value = m })
watch(inputValue, (v) => emit('queryChange', v))
// A mode switch retargets WHERE we search, not WHAT — keep the caret, don't select.
watch(searchMode, (m) => { emit('modeChange', m); if (!props.keepFocus) nextTick(() => focusInput({ selectAll: false })) })
// Reopen: select the retained query so the next keystroke replaces it. The nextTick
// matters: an open can change query and visible in the same tick, and select() needs the
// new value already written to inputValue by the props.query watch above — deferring past
// the flush guarantees that whatever order the watchers run in.
watch(() => props.visible, (v) => { if (v && !props.keepFocus) nextTick(focusInput) })
// Fall back to content search when the panel being searched closes. Keyed by slot
// so closing one panel never disturbs a search running in the other.
watch(() => props.openCommentarySlots, (slots) => {
  const slot = slotForSearchMode(searchMode.value)
  if (slot && !slots.includes(slot)) searchMode.value = 'content'
}, { deep: true })

const isBottomAnchored = computed(() => props.toolbarPosition === 'bottom')

const placeholder = computed(() =>
  searchMode.value === 'content' ? t('bookView.search.placeholderText') : (props.panelPlaceholder ?? t('bookView.search.placeholderCommentary')),
)

const matchLabel = computed(() => {
  if (!inputValue.value) return ''
  if (props.matchCount === 0) return '0 / 0'
  if (props.matchCount > 0) return `${props.currentMatch + 1} / ${props.matchCount}`
  return ''
})

function onClose() {
  // Keep inputValue as-is: the query is an in-session, per-tab value that must
  // survive closing the bar so reopening restores it. Only the tab close (or a
  // fresh session) discards it. Clearing here would emit queryChange('') and wipe it.
  emit('close')
}

function onInput(event: Event) {
  inputValue.value = (event.target as HTMLInputElement).value
}

function onKeydown(event: KeyboardEvent) {
  // Recents first: while the list is open it owns the arrows, Enter (accept the
  // highlighted suggestion) and Escape (close the list), calling preventDefault on those
  // so the bar's own Enter/Escape below don't also fire on the same press.
  const acceptingSuggestion =
    event.key === 'Enter' && recents.open.value && recents.activeIndex.value >= 0
  recents.onKeydown(event)
  if (event.defaultPrevented) {
    // Accepting a suggestion is still an Enter, so it counts as running that query:
    // re-record it to move it back to the front of the list. Without this the entry
    // the user just chose keeps sinking while newer ones stay above it.
    if (acceptingSuggestion) recents.record()
    return
  }

  if (event.key === 'Enter') {
    // Enter is this bar's only submit — there is no search button — so it is the one
    // place a query is worth recording. Per keystroke would instead fill the list with
    // the prefixes of a single search.
    recents.record()
    event.shiftKey ? emit('prev') : emit('next')
  } else if (event.key === 'Escape') {
    // the open options first, then the bar
    if (optionsOpen.value) optionsOpen.value = false
    else onClose()
  }
}

// Unique per bar: a page can mount more than one, and duplicate DOM ids would cross-wire
// each field's aria-controls to the other bar's listbox.
const listboxId = `book-view-recents-${Math.random().toString(36).slice(2)}`

const RECENTS_TITLE = t('bookView.search.recents')

/**
 * The recents chevron — the ONLY thing that opens the list here. Focus and typing
 * deliberately do not (unlike the search page): this bar sits over the text the reader
 * is in, so the list appears when asked for and never on its own.
 *
 * `onFocus` is the composable's open-the-list entry point; nothing is wired to the
 * field's own focus event, so calling it here opens the list and nothing else does.
 *
 * The guard: the popup dismisses itself on any outside click and the chevron IS outside
 * it, so that dismiss lands before this handler and the click would reopen what the user
 * meant to close. Reading `open` on pointerdown, before the popup reacts, says which of
 * the two this click really was.
 *
 * A keyboard press (Tab to the button, then Enter/Space) fires click with NO preceding
 * pointerdown — `event.detail === 0` marks those synthesised clicks. Reading the live
 * `open` state is no good there either: moving focus to the chevron blurs the field, and
 * that blur closes the list before the click ever lands.
 *
 * So the keyboard path records the state on KEYDOWN, which fires on every activation and
 * always before the blur-close and the synthesised click. Focus alone will not do: when
 * the button already has focus, pressing it again fires no focus event and the recorded
 * state would be a stale one.
 *
 * Keyboard activation also leaves focus on the chevron rather than pulling it back to
 * the field, so the button stays where the user left it. Both flags are cleared after
 * every use so neither leaks into the next press.
 */
let wasOpenOnPress = false
let wasOpenOnKeydown = false
// The listbox renders on open AND non-empty, so aria-expanded must track both or it
// advertises a list that is not in the DOM.
const recentsListVisible = computed(() => recents.open.value && recents.suggestions.value.length > 0)

function onChevronPress() {
  wasOpenOnPress = recents.open.value
}
function onChevronKeydown(event: KeyboardEvent) {
  // The two keys that synthesise a click on a button.
  if (event.key === 'Enter' || event.key === ' ') wasOpenOnKeydown = recents.open.value
}
function toggleRecents(event: MouseEvent) {
  const fromKeyboard = event.detail === 0
  const wasOpen = fromKeyboard ? wasOpenOnKeydown : wasOpenOnPress
  wasOpenOnPress = false
  wasOpenOnKeydown = false
  if (wasOpen) {
    recents.onBlur()
    return
  }
  recents.onFocus()
  // A mouse press never moves focus here (mousedown is prevented), so the caret belongs
  // back in the field; a keyboard user is ON the button and must stay there.
  if (!fromKeyboard) inputRef.value?.focus()
}

const MODE_ICONS: Record<SearchMode, Component> = {
  content: IconLayoutRowTwoFocusTop20Filled,
  'commentary-bottom': IconLayoutRowTwoFocusBottom20Filled,
  'commentary-side': IconLayoutColumnTwoFocusRight20Filled,
  'commentary-side-left': IconLayoutColumnTwoFocusLeft20Filled,
}

// Labels reuse the toolbar's wording for the text zoom and the panel toggles.
const MODE_LABELS: Record<SearchMode, string> = {
  content: t('bookView.search.scopeText'),
  'commentary-bottom': t('bookView.search.scopeBottom'),
  'commentary-side': t('bookView.search.scopeRight'),
  'commentary-side-left': t('bookView.search.scopeLeft'),
}

// Offers the book text plus each open commentary panel, so the menu only ever
// lists a target the user can actually see.
const searchModeOptions = computed<SearchMode[]>(() => [
  'content',
  ...props.openCommentarySlots.map(searchModeForSlot),
])

const barRef = ref<HTMLElement | null>(null)
/** The options dropdown is open: it continues the bar. */
const optionsOpen = ref(false)
watch(() => props.visible, (shown) => { if (!shown) optionsOpen.value = false })

const modeMenuOpen = ref(false)
const modeMenuRef = ref<HTMLElement | null>(null)
const modeBtnRef = ref<HTMLElement | null>(null)
const { justClosed } = useDropdownClose(modeMenuRef, () => (modeMenuOpen.value = false), {
  toggleButton: modeBtnRef,
})

// Closing the bar or the last panel unmounts the open menu via v-if, which
// useDropdownClose can't see; reset so it doesn't come back already open.
watch([() => props.visible, () => props.commentaryVisible], ([barVisible, hasPanels]) => {
  if (!barVisible || !hasPanels) modeMenuOpen.value = false
})

function toggleModeMenu() {
  if (justClosed.value) return
  modeMenuOpen.value = !modeMenuOpen.value
}

function selectSearchMode(mode: SearchMode) {
  const changed = mode !== searchMode.value
  searchMode.value = mode
  modeMenuOpen.value = false
  // The searchMode watch refocuses on a real change; this covers re-picking the mode
  // already active, where the watch never fires. Neither selects — see focusInput.
  if (!changed) nextTick(() => focusInput({ selectAll: false }))
}

defineExpose({ focus: focusInput })
</script>

<template>
  <Transition name="search-bar">
    <div v-if="visible" ref="barRef" class="search-bar" @mousedown="keepFieldFocus" :class="{ 'bottom-anchored': isBottomAnchored, 'options-open': optionsOpen, 'has-below': !!$slots.below }">
      <div class="search-inner">
        <!-- data-ctrlf-enabled: Ctrl+F with the caret already in this field is a no-op
             (useAppTitleBarShortcuts defers to it) instead of falling through to
             openSearch, which would re-target the bar and select-all over a query the
             user is still typing. -->
        <input
          :ref="setInputEl"
          data-ctrlf-enabled
          :value="inputValue"
          type="search"
          class="search-input"
          :placeholder="placeholder"
          spellcheck="true"
          autocomplete="off"
          role="combobox"
          aria-autocomplete="list"
          :aria-expanded="recentsListVisible"
          :aria-controls="listboxId"
          @input="onInput"
          @blur="recents.onBlur"
          @keydown="onKeydown"
        />
        <span v-if="props.statusMessage" class="search-status" :class="{ 'no-match': props.statusDanger }" :title="props.statusMessage" role="status">{{ props.statusMessage }}</span>
        <span class="match-count" :class="{ 'no-match': props.matchCount === 0 }">{{ matchLabel }}</span>
        <!-- Recents chevron, and the only way to open the list. Shown only while the
             field is empty (with a query typed the reader is searching, not browsing
             what they searched before) AND there is history to show, so it is never a
             live-looking button that does nothing. -->
        <button
          v-if="!inputValue && recents.suggestions.value.length"
          class="recents-btn"
          :class="{ active: recentsListVisible }"
          :title="RECENTS_TITLE"
          @pointerdown="onChevronPress"
          @keydown="onChevronKeydown"
          @mousedown.prevent
          @click="toggleRecents"
        >
          <IconChevronDown20Regular />
        </button>
        <!-- Recent searches, as a combobox listbox belonging to the field: sized to
             the input and styled like the mode menu, not the search page's floating
             bubble. Rows carry an × to drop a single query. -->
        <ReadingSearchRecentsDropdown
          :controller="recents"
          :open-up="isBottomAnchored"
          :listbox-id="listboxId"
        />
      </div>

      <!-- Leading separator appears only with the mode toggle it introduces: the toggle
           is its own group (where the search runs). -->
      <span v-if="props.commentaryVisible" class="sep" />
      <div v-if="props.commentaryVisible" class="mode-dropdown">
        <button
          ref="modeBtnRef"
          class="mode-btn"
          :class="{ active: searchMode !== 'content' }"
          :title="MODE_LABELS[searchMode]"
          @click="toggleModeMenu"
        >
          <component :is="MODE_ICONS[searchMode]" />
        </button>
        <div v-if="modeMenuOpen" ref="modeMenuRef" class="mode-menu" :class="{ 'open-up': isBottomAnchored }">
          <button
            v-for="mode in searchModeOptions"
            :key="mode"
            class="mode-option"
            :class="{ selected: mode === searchMode }"
            @click="selectSearchMode(mode)"
          >
            <component :is="MODE_ICONS[mode]" />
            <span>{{ MODE_LABELS[mode] }}</span>
          </button>
        </div>
      </div>
      <!-- Always shown: this divides the field (and the mode toggle, when present) from
           the match navigation, which is never hidden. -->
      <template v-if="props.searchOptions">
        <span class="sep" />
        <ReadingSearchOptions v-model:open="optionsOpen" :bar="barRef" :options="props.searchOptions" :query="inputValue" :open-up="isBottomAnchored" @press="keepFieldFocus" @done="focusInput({ selectAll: false })" />
      </template>
      <span class="sep" />

      <button class="nav-btn" :disabled="props.matchCount === 0" :title="$t('bookView.search.previousResult')" @click="emit('prev')">
        <IconChevronUp20Regular />
      </button>
      <button class="nav-btn" :disabled="props.matchCount === 0" :title="$t('bookView.search.nextResult')" @click="emit('next')">
        <IconChevronDown20Regular />
      </button>

      <span class="sep" />
      <button class="close-btn" :title="$t('components.close')" @click="onClose"><IconDismiss20Regular /></button>

      <slot name="panel" />

      <!-- Optional second row under the field (e.g. the notebook editor's replace field and buttons). -->
      <div v-if="$slots.below" class="below-row">
        <slot name="below" />
      </div>

    </div>
  </Transition>
</template>

<style scoped>
/* Anchored to the pane's .content-area (position: relative), NOT the viewport:
   each bar centers itself over its own content. */
.search-bar {
  position: absolute;
  z-index: 9999;
  top: 4px;
  inset-inline-end: 0;
  inset-inline-start: 0;
  margin: 0 auto;
  display: flex;
  align-items: center;
  gap: 2px;
  width: fit-content;
  /* Asymmetric like the reference widget (0 4px 0 9px): more room where the field
     starts, less where the buttons end. */
  padding: 2px 4px 2px 8px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-sizing: border-box;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4), 0 1px 3px rgba(0, 0, 0, 0.25);
}

.search-bar.has-below { flex-wrap: wrap; }

.below-row {
  /* as wide as the first row, and no part of the bar's own (fit-content) width: a wrapped row's width is added to the first's */
  width: 0;
  min-width: 100%;
  display: flex;
  align-items: center;
  gap: 2px;
  padding-block-start: 2px;
}

.search-inner {
  display: flex;
  align-items: center;
  padding: 1px 6px;
  gap: 4px;
  /* The global .search-inner is a tinted, bordered 999px pill — right for a search
     PAGE, wrong here. This is a find-in-page widget: VS Code's (and Chrome's) put the
     field straight into the widget with no inner container, and a pill inside the
     bar's own border reads as a box in a box. Strip it back to the bare field. */
  height: 24px;
  background: none;
  border: none;
  border-radius: 0;
  /* Positioning context for the recents listbox, which is sized to this field. */
  position: relative;
}

.search-input {
  width: 130px;
  border: none;
  background: none;
  outline: none;
  font-size: 13px;
  color: var(--text-primary);
  cursor: text;
  /* Pinned, like the reference widget's 25px input row: without it the bar's height is
     whatever the glyphs happen to be, and it drifts between fonts and zoom levels. */
  height: 24px;
}

.search-input::placeholder { color: color-mix(in srgb, var(--text-secondary) 60%, transparent); }
.search-input::-webkit-search-cancel-button { filter: grayscale(1) opacity(0.4); }

.match-count {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
  min-width: 32px;
  text-align: end;
}

.match-count.no-match { color: var(--status-danger); }

.search-status {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 180px;
  flex-shrink: 1;
  min-width: 0;
}

.search-status.no-match { color: var(--status-danger); }

.sep {
  width: 1px;
  height: 16px;
  background: var(--border-color);
  flex-shrink: 0;
  margin-inline: 1px;
}

.nav-btn, .close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 4px;
  cursor: pointer;
}

.nav-btn svg, .close-btn svg { width: 16px; height: 16px; }
.nav-btn:disabled { opacity: 0.3; cursor: default; }

.search-bar.bottom-anchored {
  top: auto;
  bottom: 4px;
}

/* Open options: one surface with the dropdown, which draws one shadow around both (ReadingSearchOptions). */
.search-bar.options-open {
  box-shadow: none;
  border-end-start-radius: 0;
  border-end-end-radius: 0;
  border-bottom-color: transparent;
}
.search-bar.bottom-anchored.options-open {
  border-radius: 0 0 8px 8px;
  border-color: transparent var(--border-color) var(--border-color);
}

.search-bar-enter-active, .search-bar-leave-active {
  transition: opacity 150ms ease, transform 150ms ease;
}
.search-bar-enter-from, .search-bar-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
.bottom-anchored.search-bar-enter-from,
.bottom-anchored.search-bar-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

.mode-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  flex-shrink: 0;
  color: var(--text-secondary);
}
.mode-btn svg { width: 16px; height: 16px; }
.mode-btn.active { color: var(--accent-color); }

/* Sits inside the input group, so it reads as part of the field rather than as
   another toolbar button. */
.recents-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 4px;
  color: var(--text-secondary);
}
.recents-btn svg { width: 14px; height: 14px; }
.recents-btn.active { color: var(--accent-color); }

.mode-dropdown { position: relative; }

.mode-menu {
  position: absolute;
  top: calc(100% + 6px);
  inset-inline-end: 0;
  min-width: 140px;
  padding: 2px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
  z-index: 100;
}
.mode-menu.open-up {
  top: auto;
  bottom: calc(100% + 6px);
}

.mode-option {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
}
.mode-option svg { width: 16px; height: 16px; flex-shrink: 0; }
.mode-option:hover { background: color-mix(in srgb, var(--text-primary) 6%, transparent); }
.mode-option.selected { color: var(--accent-color); }
</style>
