<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { onClickOutside, useElementBounding, useWindowSize } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useHostBoundingUpdates, useHostResizeObserver } from '@/composables/useHostResizeObserver'
import { IconDismiss20Regular, IconInfo20Regular } from '@iconify-prerendered/vue-fluent'
import { WORD_OPTIONS, WRAP_OPTIONS, isWrapOption, optionsConflict, parseQueryWord, splitQuery } from './queryWordSyntax'
import type { AllWords, PerWord, QueryWord, WordOption } from './queryWordSyntax'
import AppPill from '@/components/AppPill.vue'
import type { OptionsDialect, PageToggle } from './useOptionsPanelBinding'

const props = defineProps<{
  maxWordDistance: number
  requireOrdered: boolean
  contextWords: number
  /** In a reading view's search bar (ReadingSearchOptions): no context row (it shows no snippets), and the syntax help is a
   *  labeled row at the panel's end. */
  inReader?: boolean
  /** Each option's persisted "all words" setting. */
  allWords: AllWords
  /** The per-word choices (see PerWord). */
  perWord: PerWord
  /** Live search-bar text; only read for its words, never written. */
  query: string
  /** Rendered inline as a centered card on the empty search page, not as a popup. */
  asCard?: boolean
  /** A page's own second tab beside the options (its content is the "extra" slot), e.g. the user-space index management. */
  extraTabLabel?: string
  /** The panel first shows that second tab. */
  startOnExtraTab?: boolean
  /** The page's own yes/no options, under the word order row. */
  pageToggles?: PageToggle[]
  /** The options of the engine the page searches with, when it is not ours. */
  dialect?: OptionsDialect
  /** Search by meaning on; undefined = the page does not offer it. When offered, the extra tab IS search by
   *  meaning: the options tab searches by words, the extra tab by meaning. */
  searchByMeaning?: boolean
}>()

const emit = defineEmits<{
  'update:maxWordDistance': [number]
  'update:requireOrdered': [boolean]
  'update:contextWords': [number]
  setAllWords: [WordOption, boolean]
  'update:perWord': [PerWord]
  setPageToggle: [string, boolean]
  'update:searchByMeaning': [boolean]
  'update:fuzzyLevel': [number]
  close: []
}>()

type ActiveTab = 'options' | 'extra'
const activeTab = ref<ActiveTab>(props.searchByMeaning || props.startOnExtraTab ? 'extra' : 'options')

function selectTab(tab: ActiveTab) {
  activeTab.value = tab
  if (props.searchByMeaning !== undefined) emit('update:searchByMeaning', tab === 'extra')
}
// The panel shows twice (popup and card): the other copy follows the mode.
watch(() => props.searchByMeaning, (meaning) => {
  if (meaning !== undefined) activeTab.value = meaning ? 'extra' : 'options'
})

// Each option row: [all words | per word], at most one on.
//   - "All words" is the persisted setting.
//   - "Per word" picks words of the query; the choice is kept per tab.
// Neither reads nor writes the typed signs: the toggles are added to the words at search
// time, and a word's typed signs win over them (see applyWordOptions). Wrap kinds that
// conflict exclude each other: in "all words" across rows, and per word on the same word.
const LABEL_KEYS: Record<WordOption, string> = {
  wildcardPrefix: 'wildcardPrefix', wildcardSuffix: 'wildcardSuffix',
  grammarPrefix: 'grammarPrefix', grammarSuffix: 'grammarSuffix',
  fuzzy: 'fuzzy', ketiv: 'spellingVariants', inflections: 'inflections', synonyms: 'synonyms',
}

// The search term's words, by their bare text (the '@' book filter is not words); words
// with syntax beyond the toggles get no toggle.
const queryWords = computed(() => props.dialect?.wordsOf(props.query) ?? [...new Set(splitQuery(props.query).tokens
  .map(parseQueryWord).filter((w): w is QueryWord => w !== null).map((w) => w.core))])

const isAllWords = (option: WordOption) => props.allWords[option]
const isPerWord = (option: WordOption) => !isAllWords(option) && props.perWord[option] !== undefined
const wordHas = (core: string, option: WordOption) => !!props.perWord[option]?.includes(core)

function setPerWord(option: WordOption, words: string[] | undefined) {
  const next = { ...props.perWord }
  if (words) next[option] = words
  else delete next[option]
  emit('update:perWord', next)
}

function toggleAllWords(option: WordOption) {
  const on = !isAllWords(option)
  emit('setAllWords', option, on)
  if (!on) return
  setPerWord(option, undefined)
  for (const other of WRAP_OPTIONS)
    if (optionsConflict(other, option) && isAllWords(other)) emit('setAllWords', other, false)
}

function togglePerWord(option: WordOption) {
  if (isPerWord(option)) { setPerWord(option, undefined); return }
  // From "all words": keep every word checked.
  const fromAll = isAllWords(option)
  if (fromAll) emit('setAllWords', option, false)
  setPerWord(option, fromAll ? [...queryWords.value] : [])
}

function toggleWord(core: string, option: WordOption) {
  const on = !wordHas(core, option)
  const next = { ...props.perWord }
  const words = next[option] ?? []
  next[option] = on ? [...words, core] : words.filter((w) => w !== core)
  if (on && isWrapOption(option))
    for (const other of WRAP_OPTIONS)
      if (optionsConflict(other, option) && next[other]?.includes(core))
        next[other] = next[other]!.filter((w) => w !== core)
  emit('update:perWord', next)
}

// Syntax help: an info button at the tab strip's end; opens on hover, a click pins it open.
const SYNTAX_ROWS: { key: string; examples: string[] }[] = [
  { key: 'syntaxWildcard', examples: ['ישר*', '*לום'] },
  { key: 'syntaxOptional', examples: ['שלו?ם'] },
  { key: 'syntaxFuzzy', examples: ['יצחק~'] },
  { key: 'syntaxFuzzyN', examples: ['משה~2', 'משה~3'] },
  { key: 'syntaxOr', examples: ['משה | אהרן'] },
  { key: 'syntaxGrammar', examples: ['%שלום%', '%שלום', 'שלום%'] },
  { key: 'syntaxKetiv', examples: ['^שלום'] },
  { key: 'syntaxInflections', examples: ['שלום+'] },
  { key: 'syntaxSynonyms', examples: ['שלום=', 'שלום+='] },
]
const { t } = useI18n()
const syntaxRows = computed(() => props.dialect?.syntax ?? SYNTAX_ROWS.map(({ key, examples }) => ({ text: t(`fullTextSearch.options.${key}`), examples })))
const syntaxHover = ref(false)
const syntaxPinned = ref(false)
const syntaxOpen = computed(() => syntaxHover.value || syntaxPinned.value)
// Leaving the icon for the popover crosses a small gap: close only if the pointer does not arrive.
let hoverCloseTimer: ReturnType<typeof setTimeout> | undefined
function hoverSyntax(on: boolean) {
  clearTimeout(hoverCloseTimer)
  if (on) syntaxHover.value = true
  else hoverCloseTimer = setTimeout(() => { syntaxHover.value = false }, 200)
}
onBeforeUnmount(() => clearTimeout(hoverCloseTimer))
// A click pins it open; the next click closes it at once (the pointer still hovers the icon).
function toggleSyntaxPin() {
  syntaxPinned.value = !syntaxPinned.value
  if (!syntaxPinned.value) { clearTimeout(hoverCloseTimer); syntaxHover.value = false }
}
// Drawn in the host window's body (outside the card's scroll box) and kept attached to the
// info button as the layout moves.
const hostWindow = useHostWindow()
const infoBtnRef = ref<HTMLElement | null>(null)
const popoverRef = ref<HTMLElement | null>(null)
// A click anywhere else closes a pinned popover (the icon itself toggles it).
onClickOutside(popoverRef, () => { syntaxPinned.value = false; syntaxHover.value = false },
  { ignore: [infoBtnRef], window: hostWindow })
const infoBounds = useElementBounding(infoBtnRef)
useHostBoundingUpdates(infoBtnRef, infoBounds.update)
const { width: winW, height: winH } = useWindowSize({ window: hostWindow })
// The strip can move the icon without resizing it (e.g. a tab label changes): measure on open.
watch(syntaxOpen, (open) => { if (open) infoBounds.update() })
/** The popover is as wide as its content; measured, to keep it inside the window. */
const popoverWidth = ref(0)
/** Its whole height, also when capped and scrolled. */
const popoverHeight = ref(0)
useHostResizeObserver(popoverRef, () => {
  popoverWidth.value = popoverRef.value?.offsetWidth ?? 0
  popoverHeight.value = popoverRef.value?.scrollHeight ?? 0
})
const MARGIN = 8
const popoverStyle = computed(() => {
  const below = winH.value - infoBounds.bottom.value - 4 - MARGIN
  const above = infoBounds.top.value - 4 - MARGIN
  const opensUp = popoverHeight.value > below && above > below
  // Open toward the panel's inside: the icon sits at the strip's end (left in RTL), the reader's labeled row at its start.
  const rtl = !!infoBtnRef.value && hostWindow.getComputedStyle(infoBtnRef.value).direction === 'rtl'
  const width = popoverWidth.value
  const left = rtl !== !!props.inReader ? infoBounds.left.value : infoBounds.right.value - width
  return {
    ...(opensUp ? { bottom: `${winH.value - infoBounds.top.value + 4}px` } : { top: `${infoBounds.bottom.value + 4}px` }),
    left: `${Math.max(MARGIN, Math.min(left, winW.value - width - MARGIN))}px`,
    maxWidth: `${winW.value - 2 * MARGIN}px`,
    maxHeight: `${Math.max(0, opensUp ? above : below)}px`,
  }
})

function onDistanceInput(event: Event) {
  const value = parseInt((event.target as HTMLInputElement).value, 10)
  if (!isNaN(value) && value >= 0) emit('update:maxWordDistance', value)
}

const MAX_FUZZY_LEVEL = 10
function onFuzzyLevelInput(event: Event) {
  const value = parseInt((event.target as HTMLInputElement).value, 10)
  if (value >= 1 && value <= MAX_FUZZY_LEVEL) emit('update:fuzzyLevel', value)
}

function onContextWordsInput(event: Event) {
  const value = parseInt((event.target as HTMLInputElement).value, 10)
  if (!isNaN(value) && value >= 0) emit('update:contextWords', value)
}
</script>

<template>
  <div class="options-panel" :class="{ 'as-card': asCard }" @keydown.esc.stop="emit('close')">
    <div class="panel-header">
      <div class="tabs">
        <button
          class="tab-btn"
          :class="{ active: activeTab === 'options' }"
          @click="selectTab('options')"
        >
          {{ $t(props.searchByMeaning !== undefined ? 'fullTextSearch.options.regularSearch' : 'fullTextSearch.options.title') }}
        </button>
        <button
          v-if="props.extraTabLabel"
          class="tab-btn"
          :class="{ active: activeTab === 'extra' }"
          @click="selectTab('extra')"
        >
          {{ props.extraTabLabel }}
        </button>
      </div>
      <div class="syntax-info" @mouseenter="hoverSyntax(true)" @mouseleave="hoverSyntax(false)">
        <button
          ref="infoBtnRef"
          class="close-btn info-btn"
          :class="{ pinned: syntaxPinned }"
          :title="props.inReader ? undefined : $t('fullTextSearch.options.syntax')"
          :aria-expanded="syntaxOpen"
          @click="toggleSyntaxPin"
        >
          <IconInfo20Regular />
          <span v-if="props.inReader">{{ $t('fullTextSearch.options.syntax') }}</span>
        </button>
        <Teleport :to="hostWindow.document.body">
        <div
          v-if="syntaxOpen"
          ref="popoverRef"
          :style="popoverStyle"
          class="syntax-popover"
          @mousedown="props.inReader && $event.preventDefault()"
          @mouseenter="hoverSyntax(true)"
          @mouseleave="hoverSyntax(false)"
        >
          <div class="syntax-title">{{ $t('fullTextSearch.options.syntax') }}</div>
          <div v-for="row in syntaxRows" :key="row.text" class="syntax-row">
            <span class="intent">{{ row.text }}</span>
            <span class="usage"><span v-for="ex in row.examples" :key="ex" class="example">{{ ex }}</span></span>
          </div>
        </div>
        </Teleport>
      </div>
      <button v-if="!asCard" class="close-btn" :title="$t('fullTextSearch.close')" @click="emit('close')">
        <IconDismiss20Regular />
      </button>
    </div>

    <div v-if="activeTab === 'options'" class="panel-body">
      <!-- Word distance -->
      <div class="option-row">
        <label class="option-label" for="word-distance-input">{{ $t('fullTextSearch.options.wordDistance') }}</label>
        <input
          id="word-distance-input"
          type="number"
          class="distance-input"
          :value="props.maxWordDistance"
          min="0"
          max="9999"
          @input="onDistanceInput"
        />
      </div>

      <!-- Context words -->
      <div v-if="!props.dialect && !props.inReader" class="option-row">
        <label class="option-label" for="context-words-input">{{ $t('fullTextSearch.options.contextWords') }}</label>
        <input
          id="context-words-input"
          type="number"
          class="distance-input"
          :value="props.contextWords"
          min="0"
          max="9999"
          @input="onContextWordsInput"
        />
      </div>

      <!-- Order mode -->
      <div class="option-row">
        <span class="option-label">{{ $t('fullTextSearch.options.wordOrder') }}</span>
        <div class="toggle-group">
          <button
            class="toggle-btn"
            :class="{ active: !props.requireOrdered }"
            @click="emit('update:requireOrdered', false)"
          >{{ $t('fullTextSearch.options.no') }}</button>
          <button
            class="toggle-btn"
            :class="{ active: props.requireOrdered }"
            @click="emit('update:requireOrdered', true)"
          >{{ $t('fullTextSearch.options.yes') }}</button>
        </div>
      </div>

      <!-- The page's own yes/no options (another engine has many: pills, at the end) -->
      <div v-for="toggle in props.dialect ? [] : props.pageToggles ?? []" :key="toggle.id" class="page-toggle">
        <div class="option-row">
          <span class="option-label">{{ toggle.label }}</span>
          <div class="toggle-group">
            <button class="toggle-btn" :class="{ active: !toggle.on }" @click="emit('setPageToggle', toggle.id, false)">{{ $t('fullTextSearch.options.no') }}</button>
            <button class="toggle-btn" :class="{ active: toggle.on }" @click="emit('setPageToggle', toggle.id, true)">{{ $t('fullTextSearch.options.yes') }}</button>
          </div>
        </div>
        <div v-if="toggle.hint" class="option-hint">{{ toggle.hint }}</div>
      </div>

      <div class="option-separator" />

      <!-- Per-word options: [all words | per word]; per word lists the query's words. -->
      <div v-for="option in props.dialect?.wordOptions ?? WORD_OPTIONS" :key="option" class="wrap-row">
        <div class="option-row">
          <span class="option-label">{{ props.dialect?.labels[option] ?? $t(`fullTextSearch.options.${LABEL_KEYS[option]}`) }}</span>
          <div class="toggle-group">
            <button
              v-if="isPerWord(option) && queryWords.some((w) => wordHas(w, option))"
              class="toggle-btn"
              @click="setPerWord(option, [])"
            >{{ $t('fullTextSearch.options.clear') }}</button>
            <button
              class="toggle-btn"
              :class="{ active: isAllWords(option) }"
              @click="toggleAllWords(option)"
            >{{ $t('fullTextSearch.options.allWords') }}</button>
            <button
              class="toggle-btn"
              :class="{ active: isPerWord(option) }"
              @click="togglePerWord(option)"
            >{{ $t('fullTextSearch.options.perWord') }}</button>
          </div>
        </div>
        <div v-if="isPerWord(option)" class="word-toggles">
          <span v-if="!queryWords.length" class="option-hint">{{ $t('fullTextSearch.options.perWordEmpty') }}</span>
          <button
            v-for="word in queryWords"
            :key="word"
            class="toggle-btn word-toggle"
            :class="{ active: wordHas(word, option) }"
            @click="toggleWord(word, option)"
          >{{ word }}</button>
        </div>
        <div v-if="option === 'fuzzy' && props.dialect && (isAllWords(option) || isPerWord(option))" class="option-row">
          <label class="option-label" for="fuzzy-level-input">{{ $t('fullTextSearch.options.fuzzyLevel') }}</label>
          <input id="fuzzy-level-input" type="number" class="distance-input" :value="props.dialect.fuzzyLevel" min="1" :max="MAX_FUZZY_LEVEL" @input="onFuzzyLevelInput" />
        </div>
      </div>

      <template v-if="props.dialect">
        <div class="option-separator" />
        <div class="toggle-pills">
          <!-- The space between two pills is what justifying stretches. -->
          <template v-for="toggle in props.pageToggles ?? []" :key="toggle.id">
            <AppPill
              size="large"
              :active="toggle.on"
              :aria-pressed="toggle.on"
              @click="emit('setPageToggle', toggle.id, !toggle.on)"
            >{{ toggle.label }}</AppPill>{{ ' ' }}
          </template>
        </div>
      </template>
    </div>

    <div v-else-if="activeTab === 'extra'" class="extra-tab">
      <slot name="extra" />
    </div>
  </div>
</template>

<style scoped>
/* Lines of pills spread to both edges, the last one not: justified text, which flex cannot do. */
.toggle-pills {
  text-align: justify;
  line-height: 34px;
  word-spacing: 3px;
}
.toggle-pills > * {
  vertical-align: middle;
  word-spacing: normal;
}
.options-panel {
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
  /* A popup below the search bar at every width (narrow screens included), so it
     behaves as a real dropdown over the results instead of pushing them down. */
  position: absolute;
  inset-inline-start: 8px;
  top: 100%;
  z-index: 20;
  width: 360px;
  max-width: calc(100% - 16px);
  /* Fills the full height under the bar. The page measures it (the containing block,
     .search-bar-dock, is sized by its content, so a percentage would resolve against
     the bar); 60vh is the fallback when no host sets it. */
  height: var(--options-panel-height, 60vh);
  min-height: 0;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 24%);
  overflow: hidden;
}

/* Empty-page card: in-flow, bordered, centered by the page. Doubled class overrides the
   popup rule above. */
.options-panel.as-card {
  position: static;
  /* Drop the popup's z-index: as a flex item of the page card it still applies while
     static, and stacked the card above the narrow filter overlay (z-index 10). */
  z-index: auto;
  width: 380px;
  max-width: calc(100% - 32px);
  /* No cap of its own: the page card around it bounds the height (up to the full
     results area) and the body scrolls past that. */
  max-height: none;
  height: auto;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 12%);
}
.panel-header {
  display: flex;
  align-items: stretch;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
  background: var(--bg-secondary);
  height: 30px;
}
.tabs {
  display: flex;
  flex: 1;
  align-items: stretch;
  overflow: hidden;
}
.tab-btn {
  display: flex;
  align-items: center;
  padding: 0 12px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
  border-bottom: 2px solid transparent;
  border-radius: 0;
  white-space: nowrap;
  transition: color 100ms, border-color 100ms;
  margin-bottom: -1px;
}
.tab-btn:hover:not(.active) {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
}
.tab-btn.active {
  color: var(--accent-color);
  border-bottom-color: var(--accent-color);
  background: none;
}
.close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 0;
  color: var(--text-secondary);
}
.panel-body {
  padding: 8px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* When the panel hits its max-height (short windows), the option list
     scrolls instead of overflowing past the panel box. */
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}
.option-separator {
  height: 1px;
  background: var(--border-color);
  margin: 4px 0;
  flex-shrink: 0;
  transform: scaleY(0.5);
  opacity: 0.7;
}
.option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 26px;
}
.option-label {
  font-size: 12px;
  color: var(--text-primary);
  /* The caption gives way when the row is narrow (the side panel): it shrinks to an ellipsis,
     the controls beside it keep their size. */
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.option-row > :not(.option-label) {
  flex-shrink: 0;
}
.option-hint {
  color: var(--text-secondary);
  font-size: 11px;
  margin-inline-start: 4px;
}
.distance-input {
  width: 56px;
  height: 24px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--border-color);
  background: var(--input-bg);
  color: var(--text-primary);
  font-size: 12px;
  text-align: center;
  direction: ltr;
}
.distance-input:focus {
  outline: none;
  border-color: var(--accent-color);
}
.toggle-group {
  display: flex;
  gap: 4px;
}
.toggle-btn {
  flex: 1;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 11px;
  white-space: nowrap;
  border-radius: 4px;
  transition: all 100ms ease;
}
.toggle-btn:hover:not(.active) {
  background: color-mix(in srgb, var(--text-primary) 6%, var(--bg-secondary));
}
.toggle-btn.active {
  background: var(--accent-color);
  color: #fff;
  border-color: var(--accent-color);
}
/* Sized to the search bar (TopSearchBar: 30px pill, 13px text) so the panel reads as
   one scale with it, in both the dropdown and the empty-page card. Placed after the
   base rules above so these win. */
.option-row {
  min-height: 28px;
}
.option-label {
  font-size: 13px;
}
.option-hint {
  font-size: 11.5px;
}
.tab-btn {
  font-size: 12.5px;
}
.options-panel {
  /* One width for every control (inputs, yes/no, all words / per word, clear), so the
     columns line up; fits the longest label in both locales. */
  --control-width: 76px;
}
.distance-input {
  width: var(--control-width);
  font-size: 12px;
}
.toggle-btn {
  flex: none;
  width: var(--control-width);
  font-size: 12px;
}
/* Every input and button wears the search bar's pill (TopSearchBar): its height, the
   button-hover fill, no outline, 8px corners. A chosen button keeps the accent fill. */
.distance-input,
.toggle-btn {
  height: var(--page-search-height, 28px);
  border-radius: 8px;
  border: 1px solid transparent;
  background: var(--hover-bg);
}
.distance-input:focus {
  border-color: transparent;
}
.toggle-btn:hover:not(.active) {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.toggle-btn.active {
  background: var(--accent-color);
  border-color: var(--accent-color);
}
.extra-tab {
  /* A column, so the page's content can fill the tab's height (e.g. a centered download). */
  display: flex;
  flex-direction: column;
  padding: 8px 12px 10px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}

/* Syntax help: a dropdown over the panel body, under the tab strip. */
.syntax-info {
  display: flex;
  align-items: center;
  padding-inline: 4px;
}
/* In the card the icon's outer edge lines up with the book filter button's (its 12px inline margin). */
.as-card .syntax-info {
  padding-inline-end: 12px;
}
/* The book filter button's look (FullTextSearchCardFilterButton): rounded, hover fill. */
.info-btn {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: transparent;
}
.info-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.info-btn :deep(svg) {
  width: 16px;
  height: 16px;
}
.info-btn.pinned,
.info-btn[aria-expanded='true'] {
  color: var(--accent-color);
}
.syntax-popover {
  position: fixed;
  width: max-content;
  z-index: 1000;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  /* PageCard's fill, made opaque over the page background. */
  background: color-mix(in srgb, var(--text-primary) 6%, var(--bg-primary));
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 20%);
}
.syntax-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  padding: 0 4px 2px;
}
.syntax-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  border-radius: 6px;
}
.intent {
  flex: 1;
  font-size: 12px;
  color: var(--text-primary);
}
.usage {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.example {
  font-family: 'Consolas', 'Courier New', monospace;
  font-size: 11px;
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 8%, transparent);
  padding: 1px 4px;
  border-radius: 3px;
  white-space: nowrap;
}

.wrap-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.word-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
/* Word toggles size to their word and may shrink below it on a narrow panel. */
.toggle-btn.word-toggle {
  flex: 0 1 auto;
  width: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
