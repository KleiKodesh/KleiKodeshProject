<script setup lang="ts">
/**
 * "מהדורות בהיברו בוקס" dropdown in the BookView toolbar — opens a scanned edition of
 * this book from HebrewBooks.
 *
 * An edition is a separate PDF, not an overlay, so unlike BookViewVersionsDropdown beside
 * it this never touches the text: the pick opens a new tab through the same HebrewBooks
 * flow as the HebrewBooks page (local folder / cache / download), and the PDF opens at
 * the outline entry for the section the reader is in now — read at click time, so it is
 * wherever they scrolled to, not where they were when the book opened.
 *
 * A split button when a scan of the book is on this computer (the Talmud scan or one of the
 * reader's own items): the icon opens it - the last one used - and the chevron opens the list.
 * With none it is one plain button that opens the list.
 *
 * The button shows in every book (see `hasHebrewBooksEditions` in the toolbar): with no
 * catalog suggestions it still lists the reader's own items and the add options. It hosts
 * the "add from HebrewBooks" search window, which outlives the closed panel. It is collapsible: in
 * the toolbar's "more" menu it is a row whose list opens as a submenu (moreMenuRow).
 */
import { ref, computed, defineComponent, h } from 'vue'
import { IconDocumentPdf20Regular as IconHebrewBooks } from '@iconify-prerendered/vue-fluent'
import ToolbarSplitDropdown from '@/components/ToolbarSplitDropdown.vue'
import BookViewHebrewBooksPicker from './BookViewHebrewBooksPicker.vue'
import BookViewHebrewBooksAddDialog from './BookViewHebrewBooksAddDialog.vue'
import { userItemAsEdition } from './useBookEditionOpen'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useUserEditionsStore } from '@/stores/userEditionsStore'
import type { HebrewBook } from '@/features/hebrewbooks/hebrewBooksCatalog'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { useBookEditionsChoices } from './useBookEditionsChoices'
import { useI18n } from 'vue-i18n'
import type { HebrewBooksEdition } from '@/webview-host/queries.types'

const props = defineProps<{
  editions: HebrewBooksEdition[]
  talmudPdfPath: string | null
  /** No tractate scan on disk, but it can be downloaded: the list offers it. */
  talmudPdfDownloadable: boolean
}>()

const emit = defineEmits<{ 'open-change': [isOpen: boolean]; 'download-talmud': [] }>()

const { t } = useI18n()

// ── Open / close ──────────────────────────────────────────────────────────────

const dropdownRef = ref<InstanceType<typeof ToolbarSplitDropdown> | null>(null)

function closeList() {
  dropdownRef.value?.close()
}

/** The icon: the scan on this computer in one click; with none, the list. */
function onMainClick(event: MouseEvent) {
  if (!quickScan.value) dropdownRef.value?.toggleOpen()
  else quickScan.value.open(isOther(event))
}

// ── Add from HebrewBooks ─────────────────────────────────────────────────────

const paneNavigation = usePaneNavigation()
const userEditionsStore = useUserEditionsStore()
const isAddDialogOpen = ref(false)

function openAddDialog() {
  closeList()
  isAddDialogOpen.value = true
}

/** Saves the pick as this book's user item, then opens it at the current section. */
async function onAddHebrewBook(book: HebrewBook) {
  isAddDialogOpen.value = false
  const bookId = paneNavigation.activeTab.bookId ?? 0
  const row = await userEditionsStore.addHebrewBook(bookId, String(book.id), book.title)
  if (!row) return
  userEditionsStore.rememberScan(bookId, row.id)
  openHebrewBooksEdition(userItemAsEdition(row))
}

const { quickScan, isOther, openHebrewBooksEdition } = useBookEditionsChoices(() => props.editions, () => props.talmudPdfPath, closeList)
/** The toolbar's fit asks: with a scan this is a split button, and it stays on the bar longer. */
const hasLocalScan = computed(() => !!quickScan.value)

/** Asked of the toolbar: its question and the download outlive this list. */
function downloadTalmud() {
  emit('download-talmud')
}

/**
 * This control as a row of the toolbar's "more" menu: the same list as a submenu - the side-panel
 * options, the reader's own items (the bin at a row's end drops it), the tractate, the catalog
 * suggestions, and the two add options.
 */
/** The menu's body: the dropdown's own picker (the icon switch and the list), drawn in place of rows. */
const MenuBody = defineComponent({
  emits: ['close'],
  setup(_, { emit }) {
    return () => h(BookViewHebrewBooksPicker, {
      editions: props.editions,
      talmudPdfPath: props.talmudPdfPath,
      talmudPdfDownloadable: props.talmudPdfDownloadable,
      onPicked: () => emit('close'),
      onDownloadTalmud: downloadTalmud,
      onAddHebrewBook: openAddDialog,
    })
  },
})
function moreMenuRow(): ContextMenuItem {
  return { type: 'submenu', label: t('bookView.hebrewBooks.title'), icon: IconHebrewBooks, items: [], component: MenuBody }
}
defineExpose({ moreMenuRow, hasLocalScan })
</script>

<template>
  <div class="editions-wrapper">
    <ToolbarSplitDropdown
      ref="dropdownRef"
      wide
      :active="false"
      :single="!quickScan"
      :main-title="quickScan ? $t('bookView.hebrewBooks.openScan', { title: quickScan.title }) : $t('bookView.hebrewBooks.title')"
      :options-title="$t('bookView.hebrewBooks.title')"
      @toggle="onMainClick"
      @open-change="emit('open-change', $event)"
    >
      <template #icon><IconHebrewBooks /></template>
      <BookViewHebrewBooksPicker :editions="editions" :talmud-pdf-path="talmudPdfPath" :talmud-pdf-downloadable="talmudPdfDownloadable" @download-talmud="downloadTalmud" @picked="closeList" @add-hebrew-book="openAddDialog" />
    </ToolbarSplitDropdown>
    <BookViewHebrewBooksAddDialog
      v-if="isAddDialogOpen"
      :initial-term="paneNavigation.activeTab.title"
      @pick="onAddHebrewBook"
      @close="isAddDialogOpen = false"
    />
  </div>
</template>

<style scoped>
.editions-wrapper {
  position: relative;
}
</style>
