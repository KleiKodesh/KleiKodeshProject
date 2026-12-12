<script setup lang="ts">
/**
 * Notebooks: one notebook per catalog book, browsed and searched with the catalog itself
 * (BookCatalogPage, whose `openBook` opens the notebook here instead of the book).
 *
 * Notebooks are .docx files in the folder the user picks on the first visit, laid out in the
 * catalog's own folder structure, so they open from disk and in Word as well. Nothing is
 * written until the user types in a notebook: no empty files, no empty folders.
 *
 * The open notebook is the tab's `bookId` (+ title), so Back, tab switches and a reload keep it.
 * The notebook shows in FastDocViewPage in editing mode (NotebookFastDocView): the .docx as FastDocView shows it, its
 * edits and saves made through the notebook's document (useNotebookDocument). The typing is the page's
 * editor (useFastDocViewEditor).
 */
import { computed, ref, watch } from 'vue'
import { IconArrowRight20Regular, IconFolderOpen20Regular } from '@iconify-prerendered/vue-fluent'
import BookCatalogPage from '@/features/book-catalog/BookCatalogPage.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useSettingsStore } from '@/stores/settingsStore'
import { pickFolder } from '@/webview-host/bridge'
import { documentIcon } from '@/utils/documentIcons'
import { getBookById } from '@/webview-host/seforimApi'
import NotebookFastDocView from './NotebookFastDocView.vue'
import type { NotebookLocation } from './useNotebookDocument'
import type { BookRow } from '@/webview-host/queries.types'
import { t } from '@/i18n'

const settings = useSettingsStore()
const paneNavigation = usePaneNavigation()
const notebookIcon = documentIcon('notebooks')

const openBookId = computed(() => paneNavigation.activeTab.bookId)
const openBookTitle = computed(() => paneNavigation.activeTab.title)

// The notebook's place: the book's catalog folders and title, under the notebooks folder.
const location = ref<NotebookLocation | null>(null)
watch([openBookId, () => settings.notebooksFolder], async ([bookId, folder]) => {
  location.value = null
  if (bookId === undefined || !folder) return
  const book = await getBookById(bookId)
  if (bookId !== openBookId.value) return
  location.value = { folder, categoryPath: book?.categoryPath ?? [], title: book?.title ?? openBookTitle.value }
}, { immediate: true })

async function chooseFolder() {
  const folder = await pickFolder(t('notebooks.chooseFolderTitle'))
  if (folder) settings.notebooksFolder = folder
}

function openNotebook(book: Pick<BookRow, 'id' | 'title'>, openInNewTab: boolean) {
  paneNavigation.openOrUpdateActiveTab({ route: '/notebooks', bookId: book.id, title: book.title }, openInNewTab)
}

function backToCatalog() {
  paneNavigation.openOrUpdateActiveTab({ route: '/notebooks', title: t('stores.tabTitle.notebooks') })
}
</script>

<template>
  <!-- First visit: where the notebooks live. -->
  <div v-if="!settings.notebooksFolder" class="notes-first-run" dir="rtl">
    <component :is="notebookIcon.icon24" class="first-run-icon" :style="{ color: notebookIcon.color }" />
    <h2 class="first-run-title">{{ $t('notebooks.firstRunTitle') }}</h2>
    <p class="first-run-text">{{ $t('notebooks.firstRunText') }}</p>
    <button class="first-run-btn" data-testid="notebooks-choose-folder" @click="chooseFolder">
      <IconFolderOpen20Regular />
      {{ $t('notebooks.chooseFolder') }}
    </button>
  </div>

  <!-- A notebook: the .docx in FastDocView, edited in place. -->
  <div v-else-if="openBookId !== undefined" class="notebook" dir="rtl">
    <div class="notebook-bar">
      <button class="bar-btn" :title="$t('notebooks.backToCatalog')" @click="backToCatalog">
        <IconArrowRight20Regular />
      </button>
      <component :is="notebookIcon.icon20" class="notebook-bar-icon" :style="{ color: notebookIcon.color }" />
      <span class="notebook-title">{{ openBookTitle }}</span>
    </div>
    <div class="notebook-page">
      <NotebookFastDocView v-if="location" :location="location" />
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
  min-height: 0;
}
</style>
