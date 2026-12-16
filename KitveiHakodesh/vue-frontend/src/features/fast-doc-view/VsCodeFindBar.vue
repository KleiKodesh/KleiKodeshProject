<script setup lang="ts">
/**
 * The notebook's find and replace bar: VS Code's find widget (src/vs/editor/contrib/find/browser/findWidget.ts) - its fields,
 * toggles, buttons, count and keys. What they do: useVsCodeFind.ts.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconArrowDown16Regular, IconArrowUp16Regular, IconChevronDown16Regular, IconChevronLeft16Regular, IconDismiss16Regular, IconLayoutRowTwoFocusBottom20Filled,
  IconTextWholeWord16Regular,
} from '@iconify-prerendered/vue-fluent'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import type { useVsCodeFind } from './useVsCodeFind'

const props = defineProps<{
  find: ReturnType<typeof useVsCodeFind>
  query: string
  visible: boolean
  toolbarPosition: 'top' | 'bottom' | 'right' | 'left'
  /** Text is selected: "find in selection" can be turned on. */
  hasSelection: boolean
  /** The notes pane is open: its own search can be turned to. */
  canSearchNotes: boolean
}>()
const emit = defineEmits<{
  close: []
  /** The text takes the focus back, the bar stays. */
  focusText: []
  searchNotes: []
  /** About to take the focus from the text. */
  enter: []
}>()

const { t } = useI18n()
const shortcuts = useShortcutsStore()
const root = ref<HTMLElement | null>(null)
const findInput = ref<HTMLTextAreaElement | null>(null)
const replaceInput = ref<HTMLTextAreaElement | null>(null)
const caseButton = ref<HTMLElement | null>(null)
const preserveButton = ref<HTMLElement | null>(null)

/** A tooltip with its key, as it is set in Settings. */
function titled(key: string, id: string) {
  const keys = shortcuts.textFor(id)
  const text = t(`fastDocView.findReplace.${key}`)
  return keys ? `${text} (${keys})` : text
}

/** _updateMatchesCount. */
function countText() {
  const { matchCount, position, isLimited } = props.find
  if (matchCount.value === 0) return t('fastDocView.findReplace.noResults')
  return t('fastDocView.findReplace.position', { position: position.value || '?', count: `${matchCount.value}${isLimited.value ? '+' : ''}` })
}
const isNothingFound = () => props.query.length > 0 && props.find.matchCount.value === 0 && !props.find.isSearching.value

/** The field is as high as its lines (VS Code's grow with them). */
function fit(element: HTMLTextAreaElement | null) {
  if (!element) return
  element.style.height = 'auto'
  element.style.height = `${Math.min(element.scrollHeight, 120)}px`
}
watch([() => props.query, () => props.visible], () => void nextTick(() => fit(findInput.value)))
watch([props.find.replaceText, props.find.isReplaceVisible], () => void nextTick(() => fit(replaceInput.value)))

function insertAtCursor(element: HTMLTextAreaElement, text: string) {
  element.setRangeText(text, element.selectionStart, element.selectionEnd, 'end')
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Up / Down walk the history from the field's first / last line (contextScopedHistoryWidget). */
const walks = { find: -1, replace: -1 }
let isWalking = false
watch([() => props.query, props.find.replaceText], () => { if (!isWalking) walks.find = walks.replace = -1 }, { flush: 'sync' })
function walkHistory(event: KeyboardEvent, name: 'find' | 'replace', set: (text: string) => void) {
  const element = event.target as HTMLTextAreaElement
  const isUp = event.key === 'ArrowUp'
  if (isUp ? element.value.lastIndexOf('\n', element.selectionStart - 1) >= 0 && element.selectionStart > 0 : element.value.indexOf('\n', element.selectionEnd) >= 0) return
  event.preventDefault()
  const history = name === 'find' ? props.find.findHistory : props.find.replaceHistory
  if (walks[name] < 0) {
    const shown = history.lastIndexOf(element.value)
    walks[name] = shown >= 0 ? shown : history.length
  }
  const next = walks[name] + (isUp ? -1 : 1)
  if (next < 0 || next > history.length) return
  walks[name] = next
  isWalking = true
  set(history[next] ?? '')
  isWalking = false
  void nextTick(() => element.setSelectionRange(element.value.length, element.value.length))
}

// aria-disabled, never `disabled`: a button disabled while it has the focus (Replace All at work) drops it, and the bar's next key is lost
const hasMatches = computed(() => !!props.query && props.find.matchCount.value > 0)
const canReplace = computed(() => !!props.query && !props.find.isReplacing.value)
const canScope = computed(() => !!props.find.scope.value || props.hasSelection)
const isPlain = (event: KeyboardEvent) => !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
function onFindKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  const isControl = event.ctrlKey || event.metaKey
  if (event.key === 'Enter' && !event.altKey) {
    event.preventDefault()
    if (isControl) insertAtCursor(event.target as HTMLTextAreaElement, '\n')
    else void props.find.step(event.shiftKey ? 'backward' : 'forward')
  } else if (event.key === 'Tab' && isPlain(event)) {
    event.preventDefault()
    ;(props.find.isReplaceVisible.value ? replaceInput.value : caseButton.value)?.focus()
  } else if (event.key === 'ArrowDown' && isControl) {
    event.preventDefault()
    emit('focusText')
  } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && isPlain(event)) walkHistory(event, 'find', props.find.typeQuery)
}
function onReplaceKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  const isControl = event.ctrlKey || event.metaKey
  if (event.key === 'Enter' && !event.altKey && !event.shiftKey) {
    event.preventDefault()
    if (isControl) insertAtCursor(event.target as HTMLTextAreaElement, '\n')
    else void props.find.replaceOne()
  } else if (event.key === 'Tab' && !isControl && !event.altKey) {
    event.preventDefault()
    ;(event.shiftKey ? findInput.value : caseButton.value)?.focus()
  } else if (event.key === 'ArrowDown' && isControl) {
    event.preventDefault()
    emit('focusText')
  } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && isPlain(event)) walkHistory(event, 'replace', (text) => { props.find.replaceText.value = text })
}
function onCaseKeydown(event: KeyboardEvent) {
  if (event.key !== 'Tab' || !event.shiftKey || !props.find.isReplaceVisible.value) return
  event.preventDefault()
  replaceInput.value?.focus()
}
function onRegexKeydown(event: KeyboardEvent) {
  if (event.key !== 'Tab' || event.shiftKey || !props.find.isReplaceVisible.value) return
  event.preventDefault()
  preserveButton.value?.focus()
}
function onFocusIn(event: FocusEvent) {
  if (!root.value?.contains(event.relatedTarget as Node | null)) emit('enter')
}

function focusField(element: HTMLTextAreaElement | null) {
  element?.focus()
  element?.select()
}
defineExpose({
  focusFind: () => focusField(findInput.value),
  focusReplace: () => focusField(replaceInput.value),
  /** The field keeps its caret at the end (another bar's text typed on in this one). */
  continueFind: () => {
    const element = findInput.value
    element?.focus()
    element?.setSelectionRange(element.value.length, element.value.length)
  },
  isFindFocused: () => !!findInput.value && findInput.value.ownerDocument.activeElement === findInput.value,
  contains: (node: Node | null) => !!root.value?.contains(node),
})
</script>

<template>
  <Transition name="find-bar">
    <div
      v-if="visible" ref="root" class="find-bar" :class="{ 'bottom-anchored': toolbarPosition === 'bottom' }" data-test="vscode-find-bar" data-doc-find-bar
      @pointerdown.capture="emit('enter')" @focusin="onFocusIn"
    >
      <button
        class="find-button expand" :aria-expanded="find.isReplaceVisible.value" :title="$t('fastDocView.findReplace.toggleReplace')" data-test="find-toggle-replace"
        @click="find.isReplaceVisible.value = !find.isReplaceVisible.value"
      >
        <IconChevronDown16Regular v-if="find.isReplaceVisible.value" />
        <IconChevronLeft16Regular v-else class="closed-chevron" />
      </button>
      <div class="find-rows">
        <div class="find-row">
          <div class="find-field" :class="{ 'has-error': !!find.error.value, 'nothing-found': isNothingFound() }">
            <textarea
              ref="findInput" class="find-input" data-ctrlf-enabled data-test="find-input" rows="1" spellcheck="false" autocomplete="off" :value="query"
              :placeholder="$t('fastDocView.findReplace.find')" :aria-label="$t('fastDocView.findReplace.find')"
              @input="find.typeQuery(($event.target as HTMLTextAreaElement).value)" @keydown="onFindKeydown"
            />
            <button
              ref="caseButton" class="find-option" :class="{ on: find.matchCase.value }" :aria-pressed="find.matchCase.value" data-test="find-match-case"
              :title="titled('matchCase', 'doc.find.matchCase')" @click="find.toggle('matchCase', true)" @keydown="onCaseKeydown"
            >Aa</button>
            <button
              class="find-option" :class="{ on: find.wholeWord.value }" :aria-pressed="find.wholeWord.value" data-test="find-whole-word"
              :title="titled('wholeWord', 'doc.find.wholeWord')" @click="find.toggle('wholeWord', true)"
            ><IconTextWholeWord16Regular /></button>
            <button
              class="find-option" :class="{ on: find.isRegex.value }" :aria-pressed="find.isRegex.value" data-test="find-regex"
              :title="titled('regex', 'doc.find.regex')" @click="find.toggle('isRegex', true)" @keydown="onRegexKeydown"
            >.*</button>
            <div v-if="find.error.value" class="find-error" role="alert" dir="ltr">{{ find.error.value }}</div>
          </div>
          <span class="find-count" :class="{ 'nothing-found': isNothingFound() }" role="status" data-test="find-count">{{ countText() }}</span>
          <button class="find-button" :aria-disabled="!hasMatches || undefined" :tabindex="hasMatches ? 0 : -1" :title="titled('previous', 'doc.find.previous')" data-test="find-previous" @click="hasMatches && find.step('backward')"><IconArrowUp16Regular /></button>
          <button class="find-button" :aria-disabled="!hasMatches || undefined" :tabindex="hasMatches ? 0 : -1" :title="titled('next', 'doc.find.next')" data-test="find-next" @click="hasMatches && find.step('forward')"><IconArrowDown16Regular /></button>
          <button
            class="find-button" :class="{ on: !!find.scope.value }" :aria-pressed="!!find.scope.value" :aria-disabled="!canScope || undefined" :tabindex="canScope ? 0 : -1"
            :title="titled('inSelection', 'doc.find.inSelection')" data-test="find-in-selection" @click="canScope && find.toggleScope()"
          ><span class="selection-lines" aria-hidden="true" /></button>
          <button v-if="canSearchNotes" class="find-button" :title="$t('fastDocView.searchNotesPlaceholder')" data-test="find-notes" @click="emit('searchNotes')"><IconLayoutRowTwoFocusBottom20Filled /></button>
          <button class="find-button" :title="$t('fastDocView.findReplace.close')" data-test="find-close" @click="emit('close')"><IconDismiss16Regular /></button>
        </div>
        <div v-if="find.isReplaceVisible.value" class="find-row">
          <div class="find-field">
            <textarea
              ref="replaceInput" v-model="find.replaceText.value" class="find-input" data-test="replace-input" rows="1" spellcheck="false" autocomplete="off"
              :placeholder="$t('fastDocView.findReplace.replace')" :aria-label="$t('fastDocView.findReplace.replace')" @keydown="onReplaceKeydown"
            />
            <button
              ref="preserveButton" class="find-option" :class="{ on: find.preserveCase.value }" :aria-pressed="find.preserveCase.value" data-test="replace-preserve-case"
              :title="titled('preserveCase', 'doc.find.preserveCase')" @click="find.toggle('preserveCase', true)"
            >AB</button>
          </div>
          <button class="replace-button" :aria-disabled="!canReplace || undefined" :tabindex="canReplace ? 0 : -1" :title="titled('replace', 'doc.find.replaceOne')" data-test="replace-one" @click="canReplace && find.replaceOne()">{{ $t('fastDocView.findReplace.replace') }}</button>
          <button class="replace-button" :aria-disabled="!canReplace || undefined" :tabindex="canReplace ? 0 : -1" :title="titled('replaceAll', 'doc.find.replaceAll')" data-test="replace-all" @click="canReplace && find.replaceAll()">{{ $t('fastDocView.findReplace.replaceAll') }}</button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
/* placed as the readers' floating search bar (ReadingSearchBar): over the content, centered */
.find-bar {
  position: absolute;
  z-index: 9999;
  top: 4px;
  inset-inline: 0;
  margin: 0 auto;
  display: flex;
  align-items: stretch;
  gap: 2px;
  width: fit-content;
  max-width: calc(100% - 8px);
  padding: 3px 4px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-sizing: border-box;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4), 0 1px 3px rgba(0, 0, 0, 0.25);
}
.find-bar.bottom-anchored { top: auto; bottom: 4px; }
.find-rows { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.find-row { display: flex; align-items: flex-start; gap: 2px; min-width: 0; }
.find-field {
  position: relative;
  display: flex;
  align-items: flex-start;
  width: 220px;
  min-width: 90px;
  flex-shrink: 1;
  box-sizing: border-box;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
}
.find-field:focus-within { border-color: var(--accent-color); }
.find-field.nothing-found, .find-field.has-error { border-color: var(--status-danger); }
.find-input {
  flex: 1;
  min-width: 0;
  height: 22px;
  box-sizing: border-box;
  padding: 3px 6px;
  resize: none;
  overflow-y: auto;
  scrollbar-width: none;
  border: none;
  outline: none;
  background: none;
  font: inherit;
  font-size: 13px;
  line-height: 16px;
  color: var(--text-primary);
}
.find-input::placeholder { color: color-mix(in srgb, var(--text-secondary) 60%, transparent); }
.find-option, .find-button {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
}
.find-button { width: 24px; height: 24px; }
.find-option { width: 20px; height: 20px; margin-block: 1px; }
.find-option svg, .find-button svg { width: 16px; height: 16px; }
.find-option.on, .find-button.on { color: var(--accent-color); background: color-mix(in srgb, var(--accent-color) 18%, transparent); }
.find-button[aria-disabled], .replace-button[aria-disabled] { opacity: 0.3; cursor: default; }
.expand { height: auto; width: 18px; }
[dir='ltr'] .closed-chevron { transform: scaleX(-1); }
/* VS Code's "find in selection" icon: three lines of text */
.selection-lines {
  width: 12px;
  height: 10px;
  background: linear-gradient(currentColor, currentColor) 0 0 / 100% 2px no-repeat, linear-gradient(currentColor, currentColor) 0 50% / 100% 2px no-repeat,
    linear-gradient(currentColor, currentColor) 0 100% / 60% 2px no-repeat;
}
.find-count {
  min-width: 72px;
  padding-inline: 4px;
  font-size: 12px;
  line-height: 24px;
  white-space: nowrap;
  color: var(--text-secondary);
}
.find-count.nothing-found { color: var(--status-danger); }
.find-error {
  position: absolute;
  z-index: 1;
  top: 100%;
  inset-inline: -1px;
  padding: 3px 6px;
  font-size: 12px;
  background: var(--bg-secondary);
  border: 1px solid var(--status-danger);
  border-radius: 0 0 4px 4px;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.bottom-anchored .find-error { top: auto; bottom: 100%; border-radius: 4px 4px 0 0; }
.replace-button {
  height: 24px;
  padding-inline: 8px;
  border-radius: 4px;
  font-size: 12px;
  white-space: nowrap;
  color: var(--text-primary);
  cursor: pointer;
}
.find-bar-enter-active, .find-bar-leave-active { transition: opacity 150ms ease, transform 150ms ease; }
.find-bar-enter-from, .find-bar-leave-to { opacity: 0; transform: translateY(-6px); }
</style>
