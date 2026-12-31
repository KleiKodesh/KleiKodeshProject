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
 * Always a split button: the icon opens the checked edition - the reader's choice, else a scan on this
 * computer, else the recommended one - and the chevron opens the list, where a pick only moves the
 * check. With nothing to open the icon opens the list too. In the toolbar's "more" menu there is no
 * icon to press, so there a pick opens the edition, and no check is shown or moved.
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
import { useSettingsStore } from '@/stores/settingsStore'
import { getHebrewBooksEditions } from '@/webview-host/seforimApi'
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

const mainTitle = computed(() =>
  target.value && !targetNeedsEditions.value
    ? t('bookView.hebrewBooks.openScan', { title: target.value.title })
    : t('bookView.hebrewBooks.title'),
)

let isReadingEditions = false
/** The icon: opens the checked edition; with none, the list. */
async function onMainClick(event: MouseEvent) {
  const other = isOther(event)
  if (!targetNeedsEditions.value) {
    if (target.value) target.value.open(other)
    else dropdownRef.value?.toggleOpen()
    return
  }
  // The click that closed the open list only closes it.
  if (isReadingEditions || dropdownRef.value?.justClosed) return
  // The catalog's editions are read only when asked for: the first click on the icon reads them.
  const bookId = paneNavigation.activeTab.bookId ?? 0
  isReadingEditions = true
  const { editions } = await getHebrewBooksEditions(bookId, useSettingsStore().hebrewBooksLocalFolder || null)
  isReadingEditions = false
  if (paneNavigation.activeTab.bookId !== bookId) return
  const found = targetAmong(editions)
  if (found) found.open(other)
  else dropdownRef.value?.toggleOpen()
}

// ── Add from HebrewBooks ─────────────────────────────────────────────────────

const paneNavigation = usePaneNavigation()
const userEditionsStore = useUserEditionsStore()
const isAddDialogOpen = ref(false)

/** Asked from the "more" menu: the added book is opened, not checked. */
let opensAdded = false
function openAddDialog(opens: boolean) {
  closeList()
  opensAdded = opens
  isAddDialogOpen.value = true
}

/** Saves the pick as this book's user item and checks it (from the "more" menu: opens it). */
async function onAddHebrewBook(book: HebrewBook) {
  isAddDialogOpen.value = false
  const bookId = paneNavigation.activeTab.bookId ?? 0
  const row = await userEditionsStore.addHebrewBook(bookId, String(book.id), book.title)
  if (!row) return
  if (opensAdded) openHebrewBooksEdition(userItemAsEdition(row))
  else userEditionsStore.rememberScan(bookId, row.id)
}

const { target, targetAmong, targetNeedsEditions, hasLocalScan, isOther, openHebrewBooksEdition } = useBookEditionsChoices(props, closeList, downloadTalmud)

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
      opens: true,
      onOpened: () => emit('close'),
      onDownloadTalmud: downloadTalmud,
      onAddHebrewBook: () => openAddDialog(true),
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
      :main-title="mainTitle"
      :options-title="$t('bookView.hebrewBooks.title')"
      @toggle="onMainClick"
      @open-change="emit('open-change', $event)"
    >
      <template #icon><IconHebrewBooks /></template>
      <BookViewHebrewBooksPicker :editions="editions" :talmud-pdf-path="talmudPdfPath" :talmud-pdf-downloadable="talmudPdfDownloadable" @download-talmud="downloadTalmud" @add-hebrew-book="openAddDialog(false)" />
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
