<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'pageSetup', tab: 'layout', order: 10, labelKey: 'fastDocView.pageSetupGroup.title' }
</script>

<script setup lang="ts">
/**
 * Layout > Page Setup, as Word's: Margins, Orientation, Size and Columns galleries, each choice lit when it is the current section's,
 * applied to the section of the selection's first block (Word's "Apply to: This section"; one undo step). The margin presets are
 * Word's (LibreOffice's sidebar has the same values, sw/source/uibase/sidebar/PageMarginUtils.hxx: Narrow 720, Moderate 1080 left / right, Normal 1440, Wide 2880 left / right, in twips).
 * Orientation turns the paper and keeps the margins (LibreOffice's PageOrientationControl::ExecuteOrientationChange).
 * Columns, of Word's gallery: One, Two, Three (equal, 0.5 in apart) and More Columns (ColumnsDialog). Not Left and Right: the Pages view draws
 * columns of different widths equally wide.
 */
import { shallowRef } from 'vue'
import { IconChevronDown12Regular, IconColumnTriple20Regular, IconDocumentMargins20Regular, IconOrientation20Regular, IconPageFit20Regular } from '@iconify-prerendered/vue-fluent'
import { useI18n } from 'vue-i18n'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import type { FastDocViewColumns, FastDocViewPageSetup } from '@/webview-host/notebooksApi'
import ColumnsDialog from '../ColumnsDialog.vue'
import { useRibbonContext, useRibbonMenu, type RibbonLayoutPlace } from '../fastDocViewRibbon'

const { layout, editing } = useRibbonContext()
const { menuRef, menuItems, openMenu, hide } = useRibbonMenu()
const { t } = useI18n()

const MARGINS = [
  { id: 'normal', top: 1440, bottom: 1440, left: 1440, right: 1440 },
  { id: 'narrow', top: 720, bottom: 720, left: 720, right: 720 },
  { id: 'moderate', top: 1440, bottom: 1440, left: 1080, right: 1080 },
  { id: 'wide', top: 1440, bottom: 1440, left: 2880, right: 2880 },
] as const

/**
 * Word's Size gallery, portrait twips, every one as real Word writes it (Word COM PageSetup.PaperSize, saved docx read back:
 * FastDocView run 49487831388, probe branch ci/word-page-setup-probe). Word writes no w:code for these, so none is written.
 * A size counts as checked within SIZE_SLACK twips (Word's own rounding of mm papers: A4 is 11906 or 11907 in files).
 */
const SIZES = [
  { id: 'letter', width: 12240, height: 15840 },
  { id: 'legal', width: 12240, height: 20160 },
  { id: 'executive', width: 10440, height: 15120 },
  { id: 'a3', width: 16839, height: 23814 },
  { id: 'a4', width: 11907, height: 16839 },
  { id: 'a5', width: 8391, height: 11907 },
  { id: 'b5', width: 10319, height: 14571 },
] as const
const SIZE_SLACK = 20

/** Word's spacing between preset columns: 0.5 in. */
const COLUMN_SPACE = 720
const textWidth = (setup: FastDocViewPageSetup) => setup.pageWidth - setup.left - setup.right - (setup.isGutterAtTop ? 0 : setup.gutter)
/** The line between the columns stays as it is: LibreOffice's presets start from the page's own columns (viewtab.cxx SID_ATTR_PAGE_COLUMN; SwFormatCol::Init leaves the line). */
const even = (count: number) => (now: FastDocViewColumns): FastDocViewColumns => ({ count, space: COLUMN_SPACE, hasSeparator: now.hasSeparator, widths: [], spaces: [] })
/** The Columns dialog, open on the section's columns and text width. It takes the focus; closed, the caret or selection is put `back`. */
const dialog = shallowRef<{ current: FastDocViewColumns; textWidth: number; place: RibbonLayoutPlace; back: (() => void) | undefined } | null>(null)

async function openColumns(event: MouseEvent) {
  const columns = layout?.columns
  if (!columns) return
  const anchor = event.currentTarget as HTMLElement
  const place = layout.place(), back = editing?.keepCaret?.()
  const [current, setup] = await Promise.all([columns.current(place), layout.current(place)])
  const item = (id: string, checked: boolean, next: (now: FastDocViewColumns) => FastDocViewColumns): ContextMenuItem =>
    ({ type: 'checkbox', label: t(`fastDocView.columnsGroup.${id}`), checked, onChange: () => { hide(); columns.apply(next, place) } })
  const isEven = current.widths.length === 0
  openMenu(anchor, [
    item('one', current.count === 1, even(1)),
    item('two', current.count === 2 && isEven, even(2)),
    item('three', current.count === 3 && isEven, even(3)),
    { type: 'separator' },
    { label: t('fastDocView.columnsGroup.more'), action: () => { hide(); dialog.value = { current, textWidth: textWidth(setup), place, back } } },
  ])
}

function closeDialog() {
  const open = dialog.value
  dialog.value = null
  open?.back?.()
}
function applyDialog(columns: FastDocViewColumns) {
  const place = dialog.value?.place ?? null
  closeDialog()
  layout?.columns?.apply(() => columns, place)
}

async function open(event: MouseEvent, kind: 'margins' | 'orientation' | 'size') {
  if (!layout) return
  const anchor = event.currentTarget as HTMLElement
  const place = layout.place()
  const current = await layout.current(place)
  const item = (label: string, checked: boolean, change: (setup: FastDocViewPageSetup) => FastDocViewPageSetup): ContextMenuItem =>
    ({ type: 'checkbox', label, checked, onChange: () => { hide(); layout.apply(change, place) } })
  let items: ContextMenuItem[]
  if (kind === 'margins') {
    items = MARGINS.map(preset => item(t(`fastDocView.pageSetupGroup.margins.${preset.id}`),
      current.top === preset.top && current.bottom === preset.bottom && current.left === preset.left && current.right === preset.right,
      setup => ({ ...setup, top: preset.top, bottom: preset.bottom, left: preset.left, right: preset.right })))
  } else if (kind === 'orientation') {
    const landscape = current.pageWidth > current.pageHeight
    // The paper is turned and the margins stay, as LibreOffice's PageOrientationControl::ExecuteOrientationChange; the service makes the larger
    // of a pair smaller when less than MINBODY is left (DocxSetPageSetup.Fitted). Real Word turns the margins with the paper (FastDocView run
    // 49487831388): a command's way is LibreOffice's, what a file says is Word's
    const turned = (wanted: boolean) => (setup: FastDocViewPageSetup) => (setup.pageWidth > setup.pageHeight) === wanted ? setup
      : ({ ...setup, pageWidth: setup.pageHeight, pageHeight: setup.pageWidth, isLandscape: wanted })
    items = [item(t('fastDocView.pageSetupGroup.portrait'), !landscape, turned(false)), item(t('fastDocView.pageSetupGroup.landscape'), landscape, turned(true))]
  } else {
    const short = Math.min(current.pageWidth, current.pageHeight), long = Math.max(current.pageWidth, current.pageHeight)
    items = SIZES.map(size => item(t(`fastDocView.pageSetupGroup.sizes.${size.id}`), Math.abs(short - size.width) <= SIZE_SLACK && Math.abs(long - size.height) <= SIZE_SLACK, (setup) => {
      // the size it has already, by a twip less or more, and lying or standing as the section says: the file's own numbers stay
      if ((setup.pageWidth > setup.pageHeight) === setup.isLandscape && Math.abs(Math.min(setup.pageWidth, setup.pageHeight) - size.width) <= SIZE_SLACK && Math.abs(Math.max(setup.pageWidth, setup.pageHeight) - size.height) <= SIZE_SLACK) return setup
      // turned as the section says it is (LibreOffice PageSizeControl::ExecuteSizeChange: SvxPageItem::IsLandscape), also where a file's sides say otherwise;
      // Word goes by the sides there (FastDocView word-layout-probe.ps1, "orient: paper A4")
      const landscape = setup.isLandscape
      return ({ ...setup, pageWidth: landscape ? size.height : size.width, pageHeight: landscape ? size.width : size.height, isLandscape: landscape })
    }))
  }
  openMenu(anchor, items)
}
</script>

<template>
  <div v-if="layout" class="page-setup-group">
    <button class="ribbon-button with-arrow" data-test="ribbon-margins" :title="$t('fastDocView.pageSetupGroup.marginsTitle')" aria-haspopup="menu" @click="open($event, 'margins')">
      <IconDocumentMargins20Regular /><IconChevronDown12Regular class="arrow" />
    </button>
    <button class="ribbon-button with-arrow" data-test="ribbon-orientation" :title="$t('fastDocView.pageSetupGroup.orientationTitle')" aria-haspopup="menu" @click="open($event, 'orientation')">
      <IconOrientation20Regular /><IconChevronDown12Regular class="arrow" />
    </button>
    <button class="ribbon-button with-arrow" data-test="ribbon-size" :title="$t('fastDocView.pageSetupGroup.sizeTitle')" aria-haspopup="menu" @click="open($event, 'size')">
      <IconPageFit20Regular /><IconChevronDown12Regular class="arrow" />
    </button>
    <button v-if="layout.columns" class="ribbon-button with-arrow" data-test="ribbon-columns" :title="$t('fastDocView.columnsGroup.title')" aria-haspopup="menu" @click="openColumns">
      <IconColumnTriple20Regular /><IconChevronDown12Regular class="arrow" />
    </button>
    <ContextMenu ref="menuRef" :items="menuItems" />
    <ColumnsDialog v-if="dialog" :current="dialog.current" :text-width="dialog.textWidth" @apply="applyDialog" @close="closeDialog" />
  </div>
</template>

<style scoped>
.page-setup-group { display: flex; align-items: center; gap: 2px; }
.fdv-ribbon .with-arrow { width: auto; padding: 0 4px; gap: 2px; }
.fdv-ribbon .arrow { width: 10px; height: 10px; opacity: 0.75; }
</style>
