<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useInputDir } from '@/composables/useInputDir'

/**
 * A new bookmark's dropdown (one ContextMenu component row, under a toolbar's bookmark button - the
 * PDF viewer's and the book view's): its title ("New bookmark - <place>"), a separator, and an
 * empty name box with a placeholder. `done(name, keep)`:
 *   - Enter: keep, with the typed name (empty: the suggested one - the page / TOC path);
 *   - the menu closing any other way (a click outside): keep with the typed name, or DISCARD the
 *     bookmark when the box is empty;
 *   - Esc: discard.
 */
const props = defineProps<{ title: string; done: (name: string | null, keep: boolean) => void }>()
const emit = defineEmits<{ close: [] }>()

/** The row's direction: the app's language (Hebrew: right to left). */
const { locale } = useI18n()

const name = ref('')
const nameDir = useInputDir(name)
const input = ref<HTMLInputElement | null>(null)
onMounted(() => void nextTick(() => input.value?.focus()))

let finished = false
function finish(how: 'enter' | 'away' | 'cancel') {
  if (finished) return
  finished = true
  const typed = name.value.trim()
  if (how === 'enter') props.done(typed || null, true)
  else if (how === 'away') props.done(typed || null, !!typed)
  else props.done(null, false)
}
// a key while an IME composes is the IME's
function onEnter(event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  finish('enter')
  emit('close')
}
function onEscape(event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  finish('cancel')
  emit('close')
}
// The menu hid (a click outside): its rows unmount.
onBeforeUnmount(() => finish('away'))
</script>

<template>
  <div class="bookmark-new" :dir="locale.startsWith('he') ? 'rtl' : 'ltr'" @click.stop>
    <div class="title">{{ title }}</div>
    <div class="rule-h" />
    <div class="name-row">
    <input
      ref="input"
      v-model="name"
      class="name-input"
      :dir="nameDir"
      :placeholder="$t('components.sideBar.bookmarkNamePlaceholder')"
      :aria-label="$t('components.sideBar.bookmarkNamePlaceholder')"
      @keydown.enter.stop="onEnter"
      @keydown.esc.stop="onEscape"
    />
    </div>
  </div>
</template>

<style scoped>
/* ContextMenu.vue's published row metrics: the title and the box line up with the menu's rows. */
.bookmark-new {
  display: flex;
  flex-direction: column;
  min-width: 230px;
}
.title {
  /* A menu row's height, text centred - the same distance from the top as any menu's first item. */
  display: flex;
  align-items: center;
  box-sizing: border-box;
  height: var(--context-menu-row-height);
  padding: var(--context-menu-row-padding-block) var(--context-menu-row-padding-inline);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
}
.rule-h {
  margin-block-end: 6px;
}
.name-row {
  padding: 0 var(--context-menu-row-padding-inline) 6px;
}
/* The side panel search bar's look (SidePanelSearchBar), the menu's full width; an accent edge while typing. */
.name-input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  color: var(--text-primary);
  background: var(--hover-bg);
  border: 1px solid transparent;
  border-radius: 8px;
  outline: none;
  transition: border-color 120ms;
}
.name-input:focus {
  border-color: var(--accent-color);
}
.name-input::placeholder {
  color: var(--text-secondary);
}
</style>
