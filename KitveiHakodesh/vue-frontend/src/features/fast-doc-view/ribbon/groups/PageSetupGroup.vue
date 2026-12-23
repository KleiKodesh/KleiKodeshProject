<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'pageSetup', tab: 'layout', order: 10, labelKey: 'fastDocView.pageSetupGroup.title' }
</script>

<script setup lang="ts">
/**
 * Layout > Page Setup, as Word's: Margins, Orientation, Size and Columns galleries, each choice lit when it is the current section's,
 * applied to the section of the selection's first block (Word's "Apply to: This section"; one undo step). The margin presets are
 * Word's (LibreOffice's sidebar has the same values, sw/source/uibase/sidebar/PageMarginUtils.hxx: Narrow 720, Moderate 1080 left / right, Normal 1440, Wide 2880 left / right, in twips).
 * Orientation turns the paper and keeps the margins, shrinking them only when they would leave no text area, as LibreOffice's
 * PageOrientationControl::ExecuteOrientationChange does.
 * Columns, as Word's gallery: One, Two, Three (equal, 0.5 in apart), Left, Right (two columns, the narrow one a third of what the space
 * leaves, on that side - LibreOffice's sidebar presets give it a third of the text width, sw/source/uibase/uiview/viewtab.cxx
 * SID_ATTR_PAGE_COLUMN), More Columns (ColumnsDialog). "Left" is the first column (w:col order); in a right-to-left section Word may
 * mirror it - not checked.
 */
import { ref } from 'vue'
import { IconChevronDown12Regular, IconColumnTriple20Regular, IconDocumentMargins20Regular, IconOrientation20Regular, IconPageFit20Regular } from '@iconify-prerendered/vue-fluent'
import { useI18n } from 'vue-i18n'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import type { FastDocViewColumns, FastDocViewPageSetup } from '@/webview-host/notebooksApi'
import ColumnsDialog from '../ColumnsDialog.vue'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'

const layout = useRibbonContext().layout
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
const textWidth = (setup: FastDocViewPageSetup) => setup.pageWidth - setup.left - setup.right - setup.gutter
const even = (count: number): FastDocViewColumns => ({ count, space: COLUMN_SPACE, hasSeparator: false, widths: [], spaces: [] })
/** Two columns, the narrow one (a third of what the space leaves) first (`narrowFirst`) or second. */
function sided(setup: FastDocViewPageSetup, narrowFirst: boolean): FastDocViewColumns {
  const room = textWidth(setup) - COLUMN_SPACE
  const narrow = Math.round(room / 3), wide = room - narrow
  return { count: 2, space: COLUMN_SPACE, hasSeparator: false, widths: narrowFirst ? [narrow, wide] : [wide, narrow], spaces: [COLUMN_SPACE, 0] }
}
/** The Columns dialog, open on the section's columns and text width. */
const dialog = ref<{ current: FastDocViewColumns; textWidth: number } | null>(null)

async function openColumns(event: MouseEvent) {
  const columns = layout?.columns
  if (!columns) return
  const anchor = event.currentTarget as HTMLElement
  const [current, setup] = await Promise.all([columns.current(), layout.current()])
  const item = (id: string, checked: boolean, next: (setup: FastDocViewPageSetup) => FastDocViewColumns): ContextMenuItem =>
    ({ type: 'checkbox', label: t(`fastDocView.columnsGroup.${id}`), checked, onChange: () => { hide(); columns.apply((_, s) => next(s)) } })
  const isEven = current.widths.length === 0
  openMenu(anchor, [
    item('one', current.count === 1, () => even(1)),
    item('two', current.count === 2 && isEven, () => even(2)),
    item('three', current.count === 3 && isEven, () => even(3)),
    item('left', current.count === 2 && !isEven && current.widths[0]! < current.widths[1]!, (s) => sided(s, true)),
    item('right', current.count === 2 && !isEven && current.widths[0]! > current.widths[1]!, (s) => sided(s, false)),
    { type: 'separator' },
    { label: t('fastDocView.columnsGroup.more'), action: () => { hide(); dialog.value = { current, textWidth: textWidth(setup) } } },
  ])
}

function applyDialog(columns: FastDocViewColumns) {
  dialog.value = null
  layout?.columns?.apply(() => columns)
}

async function open(event: MouseEvent, kind: 'margins' | 'orientation' | 'size') {
  if (!layout) return
  const anchor = event.currentTarget as HTMLElement
  const current = await layout.current()
  const item = (label: string, checked: boolean, change: (setup: FastDocViewPageSetup) => FastDocViewPageSetup): ContextMenuItem =>
    ({ type: 'checkbox', label, checked, onChange: () => { hide(); layout.apply(change) } })
  let items: ContextMenuItem[]
  if (kind === 'margins') {
    items = MARGINS.map(preset => item(t(`fastDocView.pageSetupGroup.margins.${preset.id}`),
      current.top === preset.top && current.bottom === preset.bottom && current.left === preset.left && current.right === preset.right,
      setup => ({ ...setup, top: preset.top, bottom: preset.bottom, left: preset.left, right: preset.right })))
  } else if (kind === 'orientation') {
    const landscape = current.pageWidth > current.pageHeight
    // Word turns the margins with the paper (measured with real Word, FastDocView run 49487831388, probe branch
    // ci/word-page-setup-probe: portrait T 1152 R 1800 B 864 L 1440 -> landscape T 1440 R 1152 B 1800 L 864, and back);
    // header, footer and gutter stay. LibreOffice keeps the margins (PageOrientationControl): Word's semantics win for .docx
    const turned = (wanted: boolean) => (setup: FastDocViewPageSetup) => (setup.pageWidth > setup.pageHeight) === wanted ? setup
      : ({ ...setup, pageWidth: setup.pageHeight, pageHeight: setup.pageWidth, isLandscape: wanted,
        // The service fits margins to the paper (DocxSetPageSetup.Fitted); the raw change is sent.
        // (a negative top / bottom - text kept clear of a header - turned to a side keeps its size: w:left / w:right are ST_TwipsMeasure, unsigned, so the size is kept and the sign cannot be)
        ...(wanted ? { top: setup.left, right: Math.abs(setup.top), bottom: setup.right, left: Math.abs(setup.bottom) }
          : { top: setup.right, right: Math.abs(setup.bottom), bottom: setup.left, left: Math.abs(setup.top) }) })
    items = [item(t('fastDocView.pageSetupGroup.portrait'), !landscape, turned(false)), item(t('fastDocView.pageSetupGroup.landscape'), landscape, turned(true))]
  } else {
    const short = Math.min(current.pageWidth, current.pageHeight), long = Math.max(current.pageWidth, current.pageHeight)
    items = SIZES.map(size => item(t(`fastDocView.pageSetupGroup.sizes.${size.id}`), Math.abs(short - size.width) <= SIZE_SLACK && Math.abs(long - size.height) <= SIZE_SLACK, (setup) => {
      const landscape = setup.pageWidth > setup.pageHeight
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
    <ColumnsDialog v-if="dialog" :current="dialog.current" :text-width="dialog.textWidth" @apply="applyDialog" @close="dialog = null" />
  </div>
</template>

<style scoped>
.page-setup-group { display: flex; align-items: center; gap: 2px; }
.fdv-ribbon .with-arrow { width: auto; padding: 0 4px; gap: 2px; }
.fdv-ribbon .arrow { width: 10px; height: 10px; opacity: 0.75; }
</style>
