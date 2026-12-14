<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'clipboard', tab: 'home', order: 10, labelKey: 'fastDocView.clipboard.title' }
</script>

<script setup lang="ts">
/** Home > Clipboard: paste (split: Word's three options), cut, copy, Format Painter (useFastDocViewClipboard). */
import { markRaw, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconChevronDown12Regular,
  IconClipboardPaste20Regular,
  IconCut20Regular,
  IconCopy20Regular,
  IconPaintBrush20Regular,
  IconClipboardTextLtr20Regular,
  IconTextEffects20Regular,
  IconTextT20Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { logged } from '@/utils/errorLog'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'
import type { FastDocViewPasteOption } from '../../fastDocViewPasteHtml'

const { t } = useI18n()
const hostWindow = useHostWindow()
const clipboard = useRibbonContext().clipboard
const { menuRef, menuItems, openMenu, hide } = useRibbonMenu()

function pasteAs(option?: FastDocViewPasteOption) {
  hide()
  void clipboard?.pasteFromClipboard(option).catch(logged('ClipboardGroup: paste'))
}
function openPasteMenu(event: MouseEvent) {
  const options: [FastDocViewPasteOption, Component][] = [['keepSource', IconClipboardTextLtr20Regular], ['merge', IconTextEffects20Regular], ['textOnly', IconTextT20Regular]]
  openMenu(event, options.map(([option, icon]): ContextMenuItem => ({ label: t(`fastDocView.clipboard.${option}`), icon: markRaw(icon), action: () => pasteAs(option) })))
}
/** One click paints once, a double click keeps painting (the double click's first click must not turn it on once). */
let painterClick: number | undefined
function onPainterClick() {
  if (painterClick !== undefined) return
  painterClick = hostWindow.setTimeout(() => { painterClick = undefined; clipboard?.togglePainter(false) }, 250)
}
function onPainterDoubleClick() {
  if (painterClick !== undefined) { hostWindow.clearTimeout(painterClick); painterClick = undefined }
  clipboard?.togglePainter(true)
}
</script>

<template>
  <template v-if="clipboard">
    <div class="ribbon-split">
      <button class="ribbon-split-main" data-test="ribbon-paste" :title="clipboard.withKeys($t('fastDocView.clipboard.paste'), 'doc.paste')" @click="pasteAs()">
        <IconClipboardPaste20Regular class="paste-icon" />
      </button>
      <button class="ribbon-split-arrow" data-test="ribbon-paste-menu" :title="$t('fastDocView.clipboard.pasteMenu')" aria-haspopup="menu" @click="openPasteMenu"><IconChevronDown12Regular /></button>
    </div>
    <button class="ribbon-button" data-test="ribbon-cut" :title="clipboard.withKeys($t('fastDocView.clipboard.cut'), 'doc.cut')" @click="clipboard.cut()"><IconCut20Regular /></button>
    <button class="ribbon-button" data-test="ribbon-copy" :title="clipboard.withKeys($t('fastDocView.clipboard.copy'), 'doc.copy')" @click="clipboard.copy()"><IconCopy20Regular /></button>
    <button
      class="ribbon-button" data-test="ribbon-format-painter" :class="{ active: !!clipboard.painter.value }" :aria-pressed="!!clipboard.painter.value"
      :title="clipboard.withKeys($t('fastDocView.clipboard.formatPainterHint'), 'doc.copyFormat')"
      @click="onPainterClick" @dblclick="onPainterDoubleClick"
    ><IconPaintBrush20Regular /></button>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </template>
</template>

<style scoped>
.paste-icon { width: 20px !important; height: 20px !important; }
</style>
