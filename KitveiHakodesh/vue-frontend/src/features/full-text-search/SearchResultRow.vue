<script setup lang="ts">
import { computed } from 'vue'
/**
 * ONE search result row - the library search's and the folder search's alike: a header line
 * (title › path, optional action buttons at the far end) over a body (a clamped snippet by default).
 * The lists differ only in where their data comes from and in the buttons they add; the look lives here.
 * Clicking the header opens the result.
 */
const props = withDefaults(defineProps<{
  /** A gray line under the title whatever `path` is (the book's category path); '' = none. */
  subtitle?: string
  title: string
  /** The path after the title (the TOC path, the file's folder); '' = none. */
  path?: string
  /** The header's tooltip. */
  tooltip?: string
  /** The path is a file-system path: drawn left to right inside the right-to-left header. */
  pathIsFilePath?: boolean
  /** Draw the path as a gray subtitle line under the title, not inline after it. */
  pathAsSubtitle?: boolean
  /** The subtitle (when `path` is not drawn as it) is a file-system path: drawn left to right. */
  subtitleIsFilePath?: boolean
  /** The keyboard highlight (useInputListNavigation). */
  focused?: boolean
}>(), { subtitle: '', path: '', tooltip: '', pathIsFilePath: false, pathAsSubtitle: false, subtitleIsFilePath: false, focused: false })

const emit = defineEmits<{ open: [event: MouseEvent] }>()
/** The gray line under the title: the path itself when drawn as a subtitle, else the given subtitle. */
const subtitleText = computed(() => (props.pathAsSubtitle ? props.path : props.subtitle))
</script>

<template>
  <div class="result-item" data-nav-item :class="{ 'is-focused': focused, 'result-card': subtitleText }">
    <div class="result-header" :class="{ 'has-subtitle': subtitleText }" :title="tooltip" @click="emit('open', $event)" @auxclick.middle="emit('open', $event)">
      <span class="book-title">{{ title }}</span>
      <template v-if="path && !pathAsSubtitle">
        <span class="sep">›</span>
        <span class="toc-text" :class="{ 'file-path': pathIsFilePath }">{{ path }}</span>
      </template>
      <slot name="actions" />
    </div>
    <div v-if="subtitleText" class="result-subtitle" :title="tooltip"><span class="subtitle-text" :class="{ 'file-path': pathAsSubtitle ? pathIsFilePath : subtitleIsFilePath }">{{ subtitleText }}</span></div>
    <slot />
  </div>
</template>

<style scoped>
.result-item {
  padding: 8px var(--page-gutter, 14px);
  /* Mirror the book view's text-column width cap (רוחב מקסימלי עבור עמודת הטקסט).
     Centering keeps the result block aligned under the same reading measure. */
  max-width: var(--lines-content-max-width, none);
  margin-inline: auto;
  /* the keyboard highlight keeps a little air from the scroller's sides */
  width: calc(100% - 12px);
  position: relative;
  border-radius: 6px;
}
/* The keyboard highlight is the app-wide `[data-nav-item].is-focused` background - nothing more. */
/* On a wide pane give the results a bit more breathing room from the edges
   (רווח נוסף מהצדדים במסך רחב). Container query on the app-shell pane, so it
   reacts to the shell's width, not the viewport. */
@container app-shell (min-width: 600px) {
  .result-item {
    padding-inline: var(--page-gutter, 24px);
  }
}
.result-header {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 4px;
  font-family: var(--header-font);
  font-weight: 500;
  font-size: 1em;
  min-width: 0;
  overflow: hidden;
  user-select: text;
  color: var(--accent-color);
  transition: color 120ms;
}
.result-item.result-card {
  /* title, gray path and text read as ONE unit: a soft card, spaced from the next result */
  margin-block: 3px;
  padding-block: 10px;
  border-radius: 8px;
}
.result-header.has-subtitle {
  font-weight: 600;
  margin-bottom: 0;
  line-height: 1.2;
}
/* Not while the pointer is on one of the header's own buttons (preview, info): they are separate targets. */
.result-header:hover:not(:has(button:hover)) {
  color: color-mix(in srgb, var(--accent-color) 60%, white);
  cursor: pointer;
}
.book-title {
  color: inherit;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 1;
  min-width: 0;
  user-select: text;
}
.sep {
  color: var(--text-secondary);
  font-size: 0.85em;
  flex-shrink: 0;
  user-select: text;
}
.toc-text {
  color: inherit;
  font-size: 0.9em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 2;
  min-width: 0;
  user-select: text;
}
.result-subtitle {
  color: color-mix(in srgb, var(--text-secondary) 70%, transparent);
  font-size: 0.7em;
  line-height: 1.2;
  /* A hairline between the title and the subtitle (library: the category path, folder search: the folder). */
  border-top: 1px solid var(--border-color, rgba(128, 128, 128, 0.25));
  margin-top: 3px;
  padding-top: 3px;
  margin-bottom: 6px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: text;
}
.subtitle-text {
  /* Takes its direction from its own text: a Hebrew path reads right to left, flush right; a Latin one stays left to right. */
  display: block;
  unicode-bidi: plaintext;
  text-align: start;
  overflow: hidden;
  text-overflow: ellipsis;
}
.toc-text.file-path {
  direction: ltr;
  unicode-bidi: plaintext;
}
</style>
