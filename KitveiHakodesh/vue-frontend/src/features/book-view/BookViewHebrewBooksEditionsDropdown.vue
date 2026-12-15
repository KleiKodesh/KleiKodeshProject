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
 * The button shows in every book (see `hasHebrewBooksEditions` in the toolbar): with no
 * catalog suggestions it still lists the reader's own items and the add options. It hosts
 * the "add from HebrewBooks" search window, which outlives the closed panel. It is collapsible: in
 * the toolbar's "more" menu it is a row whose list opens as a submenu (moreMenuRow).
 */
import { ref, computed, inject, defineComponent, h } from 'vue'
import { IconDocumentPdf20Regular as IconHebrewBooks } from '@iconify-prerendered/vue-fluent'
import { useDropdownClose } from '@/composables/useDropdownClose'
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

const isOpen = ref(false)
const dropdownRef = ref<HTMLElement | null>(null)
const toggleButtonRef = ref<HTMLElement | null>(null)

function setOpen(value: boolean) {
  isOpen.value = value
  emit('open-change', value)
}

const { justClosed } = useDropdownClose(dropdownRef, () => setOpen(false), {
  toggleButton: toggleButtonRef,
})

function toggleOpen() {
  if (justClosed.value) return
  setOpen(!isOpen.value)
}

// ── Add from HebrewBooks ─────────────────────────────────────────────────────

const paneNavigation = usePaneNavigation()
const userEditionsStore = useUserEditionsStore()
const isAddDialogOpen = ref(false)

function openAddDialog() {
  setOpen(false)
  isAddDialogOpen.value = true
}

/** Saves the pick as this book's user item, then opens it at the current section. */
async function onAddHebrewBook(book: HebrewBook) {
  isAddDialogOpen.value = false
  const row = await userEditionsStore.addHebrewBook(paneNavigation.activeTab.bookId ?? 0, String(book.id), book.title)
  if (row) choices.openHebrewBooksEdition(userItemAsEdition(row))
}

const choices = useBookEditionsChoices(() => props.editions, () => props.talmudPdfPath, () => setOpen(false))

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
defineExpose({ moreMenuRow })

const dropdownPositionClass = computed(() => "dropdown-top")

</script>

<template>
  <div class="editions-wrapper">
    <button
      ref="toggleButtonRef"
      class="editions-toggle"
      :class="{ active: isOpen }"
      :title="$t('bookView.hebrewBooks.title')"
      :aria-label="$t('bookView.hebrewBooks.title')"
      @click="toggleOpen"
    >
      <IconHebrewBooks />
    </button>

    <div v-if="isOpen" ref="dropdownRef" class="editions-dropdown" :class="dropdownPositionClass">
      <BookViewHebrewBooksPicker :editions="editions" :talmud-pdf-path="talmudPdfPath" :talmud-pdf-downloadable="talmudPdfDownloadable" @download-talmud="downloadTalmud" @picked="setOpen(false)" @add-hebrew-book="openAddDialog" />
    </div>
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

/* ── Toggle button — inherits toolbar button styles from main.css ── */
.editions-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  /* The toolbar's button size — the overflow arithmetic charges every control one of these. */
  width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  padding: 6px;
  border-radius: 4px;
  flex-shrink: 0;
}
.editions-toggle.active {
  color: var(--accent-color);
}

/* ── Dropdown panel ── */
.editions-dropdown {
  position: absolute;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
  z-index: 100;
  overflow: hidden;
  /* the toolbar's grab cursor is inherited by what hangs off it; dragging belongs to the bar only */
  cursor: default;
}

/* ── Positioning based on toolbar position ── */
.dropdown-top {
  top: calc(100% + 4px);
  inset-inline-start: 0;
}

.dropdown-bottom {
  bottom: calc(100% + 4px);
  inset-inline-start: 0;
}

.dropdown-left {
  top: 0;
  inset-inline-end: calc(100% + 4px);
}

.dropdown-right {
  top: 0;
  inset-inline-start: calc(100% + 4px);
}

</style>
