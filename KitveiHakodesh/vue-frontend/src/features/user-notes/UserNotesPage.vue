<script setup lang="ts">
/**
 * User notes: one notebook per catalog book, browsed and searched with the catalog itself
 * (BookCatalogPage, whose `openBook` opens the notebook here instead of the book).
 *
 * Notebooks are .docx files in the folder the user picks on the first visit, laid out in the
 * catalog's own folder structure, so they open from disk and in Word as well. Nothing is
 * written until the user types in a notebook: no empty files, no empty folders.
 *
 * The open notebook is the tab's `bookId` (+ title), so Back, tab switches and a reload keep it.
 * For now the editor is a placeholder that saves nothing.
 */
import { computed } from 'vue'
import { IconArrowRight20Regular, IconFolderOpen20Regular } from '@iconify-prerendered/vue-fluent'
import BookCatalogPage from '@/features/book-catalog/BookCatalogPage.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useSettingsStore } from '@/stores/settingsStore'
import { pickFolder } from '@/webview-host/bridge'
import { documentIcon } from '@/utils/documentIcons'
import type { BookRow } from '@/webview-host/queries.types'
import { t } from '@/i18n'

const settings = useSettingsStore()
const paneNavigation = usePaneNavigation()
const notebookIcon = documentIcon('userNotes')

const openBookId = computed(() => paneNavigation.activeTab.bookId)
const openBookTitle = computed(() => paneNavigation.activeTab.title)

async function chooseFolder() {
  const folder = await pickFolder(t('userNotes.chooseFolderTitle'))
  if (folder) settings.userNotesFolder = folder
}

function openNotebook(book: Pick<BookRow, 'id' | 'title'>, openInNewTab: boolean) {
  paneNavigation.openOrUpdateActiveTab({ route: '/user-notes', bookId: book.id, title: book.title }, openInNewTab)
}

function backToCatalog() {
  paneNavigation.openOrUpdateActiveTab({ route: '/user-notes', title: t('stores.tabTitle.userNotes') })
}
</script>

<template>
  <!-- First visit: where the notebooks live. -->
  <div v-if="!settings.userNotesFolder" class="notes-first-run" dir="rtl">
    <component :is="notebookIcon.icon24" class="first-run-icon" :style="{ color: notebookIcon.color }" />
    <h2 class="first-run-title">{{ $t('userNotes.firstRunTitle') }}</h2>
    <p class="first-run-text">{{ $t('userNotes.firstRunText') }}</p>
    <button class="first-run-btn" data-testid="user-notes-choose-folder" @click="chooseFolder">
      <IconFolderOpen20Regular />
      {{ $t('userNotes.chooseFolder') }}
    </button>
  </div>

  <!-- A notebook: placeholder editor, saves nothing yet. -->
  <div v-else-if="openBookId !== undefined" class="notebook" dir="rtl">
    <div class="notebook-bar">
      <button class="bar-btn" :title="$t('userNotes.backToCatalog')" @click="backToCatalog">
        <IconArrowRight20Regular />
      </button>
      <component :is="notebookIcon.icon20" class="notebook-bar-icon" :style="{ color: notebookIcon.color }" />
      <span class="notebook-title">{{ openBookTitle }}</span>
    </div>
    <div class="notebook-page">
      <div class="notebook-editor" contenteditable="plaintext-only" :data-placeholder="$t('userNotes.editorPlaceholder')" />
    </div>
  </div>

  <BookCatalogPage v-else :open-book="openNotebook" />
</template>

<style scoped>
.notes-first-run {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 32px var(--page-gutter, 16px);
  text-align: center;
}
.first-run-icon {
  width: 48px;
  height: 48px;
}
.first-run-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}
.first-run-text {
  margin: 0;
  max-width: 420px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}
.first-run-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 16px;
  font-size: 13px;
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
.notebook {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.notebook-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: var(--page-bar-padding, 8px 12px);
  border-bottom: 1px solid var(--border-color);
}
.notebook-bar-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}
.notebook-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.notebook-page {
  flex: 1;
  overflow: auto;
  padding: 16px var(--page-gutter, 16px);
}
.notebook-editor {
  max-width: 760px;
  min-height: 100%;
  margin-inline: auto;
  padding: 24px 32px;
  font-size: 16px;
  line-height: 1.8;
  color: var(--text-primary);
  background: var(--bg-primary, transparent);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  outline: none;
  white-space: pre-wrap;
}
.notebook-editor:empty::before {
  content: attr(data-placeholder);
  color: var(--text-secondary);
}
</style>
