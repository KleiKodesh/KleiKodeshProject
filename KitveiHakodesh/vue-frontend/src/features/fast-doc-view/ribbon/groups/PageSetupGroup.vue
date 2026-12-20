<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'pageSetup', tab: 'layout', order: 10, labelKey: 'fastDocView.pageSetupGroup.title' }
</script>

<script setup lang="ts">
/**
 * Layout > Page Setup, as Word's: Margins, Orientation and Size galleries, each choice lit when it is the current section's, applied
 * to the section of the selection's first block (Word's "Apply to: This section"; one undo step). The margin presets are Word's (LibreOffice's sidebar has the same values,
 * sw/source/uibase/sidebar/PageMarginUtils.hxx: Narrow 720, Moderate 1080 left / right, Normal 1440, Wide 2880 left / right, in twips).
 * Orientation turns the paper and keeps the margins, shrinking them only when they would leave no text area, as LibreOffice's
 * PageOrientationControl::ExecuteOrientationChange does.
 */
import { IconChevronDown12Regular, IconDocumentMargins20Regular, IconOrientation20Regular, IconPageFit20Regular } from '@iconify-prerendered/vue-fluent'
import { useI18n } from 'vue-i18n'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import type { FastDocViewPageSetup } from '@/webview-host/notebooksApi'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'

const layout = useRibbonContext().layout
const { menuRef, menuItems, openMenu, hide } = useRibbonMenu()
const { t } = useI18n()

/** The least text area between the margins: LibreOffice's MINBODY (FastDocView DocxSetPageSetup.MinBody). */
const MIN_BODY = 57

const MARGINS = [
  { id: 'normal', top: 1440, bottom: 1440, left: 1440, right: 1440 },
  { id: 'narrow', top: 720, bottom: 720, left: 720, right: 720 },
  { id: 'moderate', top: 1440, bottom: 1440, left: 1080, right: 1080 },
  { id: 'wide', top: 1440, bottom: 1440, left: 2880, right: 2880 },
] as const

/**
 * Word's Size gallery, portrait twips. Letter, A4 (11907 x 16839) and A5 (8391 x 11907) as real Word writes them (Word COM
 * PageSetup.PaperSize, FastDocView runs 49487831388 and 50609292676); Legal, Executive, A3 and B5 from the paper standards -
 * not checked against Word yet.
 */
const SIZES = [
  { id: 'letter', width: 12240, height: 15840 },
  { id: 'legal', width: 12240, height: 20160 },
  { id: 'executive', width: 10440, height: 15120 },
  { id: 'a3', width: 16838, height: 23811 },
  { id: 'a4', width: 11907, height: 16839 },
  { id: 'a5', width: 8391, height: 11907 },
  { id: 'b5', width: 10319, height: 14571 },
] as const

/** Margins kept inside the paper: the larger of each pair shrinks until MIN_BODY is left (PageOrientationControl::ExecuteOrientationChange). */
function fitted(setup: FastDocViewPageSetup): FastDocViewPageSetup {
  const next = { ...setup }
  const overWidth = next.left + next.right + next.gutter + MIN_BODY - next.pageWidth
  if (overWidth > 0) { if (next.left <= next.right) next.right = Math.max(0, next.right - overWidth); else next.left = Math.max(0, next.left - overWidth) }
  const overHeight = Math.abs(next.top) + Math.abs(next.bottom) + MIN_BODY - next.pageHeight
  if (overHeight > 0) { if (Math.abs(next.top) <= Math.abs(next.bottom)) next.bottom = Math.max(0, next.bottom - overHeight); else next.top = Math.max(0, next.top - overHeight) }
  return next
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
      : fitted({ ...setup, pageWidth: setup.pageHeight, pageHeight: setup.pageWidth, isLandscape: wanted,
        // (a negative top / bottom - text kept clear of a header - turned to a side keeps its size: sides are never negative)
        ...(wanted ? { top: setup.left, right: Math.abs(setup.top), bottom: setup.right, left: Math.abs(setup.bottom) }
          : { top: setup.right, right: Math.abs(setup.bottom), bottom: setup.left, left: Math.abs(setup.top) }) })
    items = [item(t('fastDocView.pageSetupGroup.portrait'), !landscape, turned(false)), item(t('fastDocView.pageSetupGroup.landscape'), landscape, turned(true))]
  } else {
    const short = Math.min(current.pageWidth, current.pageHeight), long = Math.max(current.pageWidth, current.pageHeight)
    items = SIZES.map(size => item(t(`fastDocView.pageSetupGroup.sizes.${size.id}`), short === size.width && long === size.height, (setup) => {
      const landscape = setup.pageWidth > setup.pageHeight
      return fitted({ ...setup, pageWidth: landscape ? size.height : size.width, pageHeight: landscape ? size.width : size.height, isLandscape: landscape })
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
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.page-setup-group { display: flex; align-items: center; gap: 2px; }
.fdv-ribbon .with-arrow { width: auto; padding: 0 4px; gap: 2px; }
.fdv-ribbon .arrow { width: 10px; height: 10px; opacity: 0.75; }
</style>
