<script setup lang="ts">
// Edge-style settings sidebar: title, search, then one row per category with a
// thin Fluent line icon. The selected row gets a soft fill and a short accent bar
// on its leading edge.
import type { Component } from 'vue'
import {
  IconWeatherMoon20Regular,
  IconApps20Regular,
  IconPanelLeft20Regular,
  IconEyeOff20Regular,
  IconCalendarRtl20Regular,
  IconLibrary20Regular,
  IconSearchSparkle20Regular,
  IconFolderSearch20Regular,
  IconArrowReset20Regular,
  IconArrowSync20Regular,
  IconKeyboard20Regular,
  IconInfo20Regular,
  IconSettings20Regular,
  IconBook20Regular,
} from '@iconify-prerendered/vue-fluent'
import IconHebrewBooksRegular from '@/components/IconHebrewBooksRegular.vue'
import IconNotebookRtl20 from '@/components/IconNotebookRtl20.vue'

const props = defineProps<{
  entries: { id: string; label: string }[]
  /** Highlighted entry; empty while a search shows every category. */
  activeId: string
}>()

const emit = defineEmits<{
  (event: 'navigate', sectionId: string): void
}>()

// The glyphs the app uses for each feature elsewhere (tabs, home cards, toolbar
// buttons), in their single-colour outline form: they take the text colour, never a brand colour.
const SECTION_ICONS: Record<string, Component> = {
  'section-theme': IconWeatherMoon20Regular, // ThemeToggle
  'section-app': IconApps20Regular,
  'section-book-display': IconBook20Regular, // outline of the book tab icon
  'section-commentary-display': IconPanelLeft20Regular, // book view commentary button
  'section-censor-divine-names': IconEyeOff20Regular, // SelectionToolbar
  'section-calendar': IconCalendarRtl20Regular,
  'section-library': IconLibrary20Regular,
  'section-search-index': IconSearchSparkle20Regular,
  'section-hebrewbooks': IconHebrewBooksRegular, // outline of the app's HebrewBooks icon
  'section-notebooks': IconNotebookRtl20, // the notebooks tab icon
  'section-localfiles': IconFolderSearch20Regular,
  'section-reset': IconArrowReset20Regular,
  'section-updates': IconArrowSync20Regular, // app nav update item
  'section-shortcuts': IconKeyboard20Regular,
  'section-about': IconInfo20Regular,
}
</script>

<template>
  <nav class="settings-side-nav">
    <h1 class="side-nav-title">{{ $t('settings.page.title') }}</h1>
    <ul class="side-nav-list">
      <li v-for="entry in props.entries" :key="entry.id">
        <button
          class="side-nav-item"
          :class="{ selected: entry.id === props.activeId }"
          :aria-current="entry.id === props.activeId ? 'page' : undefined"
          @click="emit('navigate', entry.id)"
        >
          <component :is="SECTION_ICONS[entry.id] ?? IconSettings20Regular" class="side-nav-icon" />
          <span class="side-nav-label">{{ entry.label }}</span>
        </button>
      </li>
    </ul>
  </nav>
</template>

<style scoped>
.settings-side-nav {
  display: flex;
  flex-direction: column;
  width: 232px;
  height: 100%;
  box-sizing: border-box;
  padding: 12px 6px 16px;
  background: var(--bg-toolbar);
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}

.side-nav-title {
  margin: 2px 10px 10px;
  font-family: var(--header-font, inherit);
  font-size: 16px;
  font-weight: 600;
  line-height: 24px;
  color: var(--text-primary);
}


.side-nav-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.side-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 30px;
  padding: 4px 10px;
  background: transparent;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 400;
  text-align: start;
  transition: background-color 100ms ease;
}

.side-nav-item:hover {
  background: var(--hover-bg);
}

.side-nav-item:active {
  background: var(--hover-bg);
  color: var(--accent-color);
}

.side-nav-item.selected {
  background: var(--hover-bg);
  color: var(--accent-color);
}

.side-nav-item:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}

.side-nav-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  color: var(--text-secondary);
}

.side-nav-item:hover .side-nav-icon {
  color: var(--text-primary);
}
.side-nav-item.selected .side-nav-icon {
  color: var(--accent-color);
}

.side-nav-label {
  flex: 1;
  min-width: 0;
  overflow-wrap: break-word;
}
</style>
