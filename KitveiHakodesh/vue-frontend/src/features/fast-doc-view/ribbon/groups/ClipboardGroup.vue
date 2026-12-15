<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'clipboard', tab: 'more', order: 10, labelKey: 'fastDocView.clipboard.title', twoRows: true }
</script>

<script setup lang="ts">
/** More > Clipboard: paste (split: Word's three options), cut, copy ; under it Select all (useFastDocViewClipboard). The Format Painter is on Home. */
import { useI18n } from 'vue-i18n'
import {
  IconChevronDown12Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { logged } from '@/utils/errorLog'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'
import IconWord, { type WordIconName } from '../IconWord.vue'
import { wordIcon } from '../wordIcon'
import type { FastDocViewPasteOption } from '../../fastDocViewPasteHtml'

const { t } = useI18n()
const { clipboard, editing } = useRibbonContext()
const { menuRef, menuItems, openMenu, hide } = useRibbonMenu()

function pasteAs(option?: FastDocViewPasteOption) {
  hide()
  void clipboard?.pasteFromClipboard(option).catch(logged('ClipboardGroup: paste'))
}
function openPasteMenu(event: MouseEvent) {
  const options: [FastDocViewPasteOption, WordIconName][] = [['keepSource', 'pasteKeepSource'], ['merge', 'pasteMerge'], ['textOnly', 'pasteText']]
  openMenu(event, options.map(([option, icon]): ContextMenuItem => ({ label: t(`fastDocView.clipboard.${option}`), icon: wordIcon(icon), action: () => pasteAs(option) })))
}
</script>

<template>
  <template v-if="clipboard">
    <div class="ribbon-split">
      <button class="ribbon-split-main" data-test="ribbon-paste" :title="clipboard.withKeys($t('fastDocView.clipboard.paste'), 'doc.paste')" @click="pasteAs()">
        <IconWord name="paste" />
      </button>
      <button class="ribbon-split-arrow" data-test="ribbon-paste-menu" :title="$t('fastDocView.clipboard.pasteMenu')" aria-haspopup="menu" @click="openPasteMenu"><IconChevronDown12Regular /></button>
    </div>
    <button class="ribbon-button" data-test="ribbon-cut" :title="clipboard.withKeys($t('fastDocView.clipboard.cut'), 'doc.cut')" @click="clipboard.cut()"><IconWord name="cut" /></button>
    <button class="ribbon-button" data-test="ribbon-copy" :title="clipboard.withKeys($t('fastDocView.clipboard.copy'), 'doc.copy')" @click="clipboard.copy()"><IconWord name="copy" /></button>
    <button v-if="editing" class="ribbon-button" data-test="ribbon-select-all" :title="`${$t('fastDocView.editingGroup.selectAll')} (Ctrl+A)`" @click="editing.selectAll()"><IconWord name="selectAll" /></button>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </template>
</template>
