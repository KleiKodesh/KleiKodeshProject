<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'headerFooter', tab: 'insert', order: 30, labelKey: 'fastDocView.headerFooterGroup.title' }
</script>

<script setup lang="ts">
/**
 * Insert > Header & Footer: a header or a footer put on or taken out, for the selection's section or for all, as LibreOffice's Insert > Header and Footer
 * menus (its page style, or "All"; SwWrtShell::ChangeHeaderOrFooter). Taking one out asks first, as there (ChangeHeaderOrFooter, DeleteHeaderDialog).
 */
import { shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconChevronDown12Regular, IconDocumentFooter20Regular, IconDocumentHeader20Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import type { FastDocViewHeaderFooterSwitch } from '@/webview-host/notebooksApi'
import { useRibbonContext, useRibbonMenu, type RibbonLayoutPlace } from '../fastDocViewRibbon'

const { headers = null, editing } = useRibbonContext()
const { t } = useI18n()
const { menuRef, menuItems, openMenu, hide } = useRibbonMenu()

type Part = 'header' | 'footer'
const PARTS = [{ part: 'header' as const, icon: IconDocumentHeader20Regular }, { part: 'footer' as const, icon: IconDocumentFooter20Regular }]
const removing = shallowRef<{ part: Part; whole: boolean; place: RibbonLayoutPlace; back?: () => void } | null>(null)

async function open(event: MouseEvent, part: Part) {
  if (!headers) return
  const anchor = event.currentTarget as HTMLElement
  const place = headers.place()
  const current = await headers.current(place)
  const label = (name: string) => t(`fastDocView.headerFooterGroup.${name}`)
  const isOn = current.shown.slice(part === 'header' ? 0 : 3, part === 'header' ? 3 : 6).some((id) => id !== 0)
  const item = (name: string, checked: boolean, change: (on: boolean) => void): ContextMenuItem => ({ type: 'checkbox', label: label(name), checked, onChange: () => { hide(); change(!checked) } })
  const put = (on: boolean, whole: boolean) => {
    if (on) headers.switch(part, true, whole, place)
    else removing.value = { part, whole, place, back: editing?.keepCaret?.() }
  }
  const choice = (which: FastDocViewHeaderFooterSwitch, checked: boolean) => item(which, checked, (on) => headers.switch(which, on, false, place))
  const several = current.sectionCount > 1
  openMenu(anchor, [
    item(several ? `${part}Section` : part, isOn, (on) => put(on, false)),
    ...(several ? [
      { type: 'text', label: label(`${part}All`), action: () => put(true, true) },
      { type: 'text', label: label(`${part}RemoveAll`), action: () => put(false, true) },
    ] satisfies ContextMenuItem[] : []),
    { type: 'separator' },
    choice('firstPage', current.hasDifferentFirstPage),
    choice('oddEven', current.hasDifferentOddAndEven),
  ])
}

function remove() {
  const one = removing.value
  removing.value = null
  one?.back?.()
  if (one) headers?.switch(one.part, false, one.whole, one.place)
}
function keep() {
  const back = removing.value?.back
  removing.value = null
  back?.()
}
</script>

<template>
  <div v-if="headers" class="header-footer-group">
    <button
      v-for="one in PARTS" :key="one.part" class="ribbon-button with-arrow" :data-test="`ribbon-${one.part}`" :title="$t(`fastDocView.headerFooterGroup.${one.part}`)"
      aria-haspopup="menu" @click="open($event, one.part)"
    ><component :is="one.icon" /><IconChevronDown12Regular class="arrow" /></button>
    <ContextMenu ref="menuRef" :items="menuItems" />
    <ConfirmDialog
      v-if="removing" :title="$t(`fastDocView.headerFooterGroup.${removing.part}RemoveTitle`)" :desc="$t(`fastDocView.headerFooterGroup.${removing.part}RemoveText`)"
      :confirm-label="$t('fastDocView.headerFooterGroup.remove')" take-focus @confirm="remove" @cancel="keep"
    />
  </div>
</template>

<style scoped>
.header-footer-group { display: flex; align-items: center; gap: 2px; }
.fdv-ribbon .with-arrow { width: auto; padding: 0 4px; gap: 2px; }
.fdv-ribbon .arrow { width: 10px; height: 10px; opacity: 0.75; }
</style>
