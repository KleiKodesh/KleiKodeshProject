<script setup lang="ts">
/**
 * Editing mode's formatting bar, under the FastDocView toolbar (shown / hidden by the toolbar's toggle), Word-style:
 * paragraph style (the font controls are the ribbon's Home > Font group, ribbon/groups/FontGroup.vue). The state (what the selection looks
 * like, the last colours) and the actions are useFastDocViewFormatting's, shared with the editing keys. Buttons and
 * menus keep the focus in the text (mousedown.prevent on the bar, as ContextMenu's rows). `embedded`: drawn inside the ribbon's Home tab (ribbon/FastDocViewRibbon.vue)
 * after its groups; its controls move out into ribbon groups (ribbon/groups) one group at a time.
 */
import { computed, markRaw, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useI18n } from 'vue-i18n'
import { IconChevronDown12Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import FastDocViewStyleList, { type StyleChoice } from './FastDocViewStyleList.vue'
import type { FastDocViewParagraphStyleId } from '@/webview-host/notebooksApi'
import type { FastDocViewFormatting, FormatShortcutId } from './useFastDocViewFormatting'
import type { RibbonFormatting } from './ribbon/fastDocViewRibbon'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'

const props = defineProps<{ formatting: RibbonFormatting; embedded?: boolean }>()
const { t } = useI18n()
const shortcuts = useShortcutsStore()
const f = props.formatting
const hostWindow = useHostWindow()

// ── Paragraph style ──
const STYLE_KEYS: Record<FastDocViewParagraphStyleId, FormatShortcutId> = {
  Normal: 'doc.format.normal', Heading1: 'doc.format.heading1', Heading2: 'doc.format.heading2', Heading3: 'doc.format.heading3',
}
const styleLabel = (style: FastDocViewParagraphStyleId) =>
  style === 'Normal' ? t('fastDocView.formatBar.normal') : t('fastDocView.formatBar.heading', { level: Number(style.slice(-1)) })
const styleChoices = computed<StyleChoice[]>(() => (['Normal', 'Heading1', 'Heading2', 'Heading3'] as const).map((value) => ({
  value, label: styleLabel(value), keys: shortcuts.textFor(STYLE_KEYS[value]),
})))

// ── Menus: one ContextMenu, filled by the control that opened it ──
const menuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
const menuItems = ref<ContextMenuItem[]>([])
/** The control the open menu hangs from; a press on it closes the menu (the menu's outside press hides it first). */
let openAnchor: HTMLElement | null = null
let closedByPressOn: HTMLElement | null = null
const anchorOf = (element: HTMLElement) => (element.closest('.format-control') ?? element) as HTMLElement
// the menu's outside listener hides it on the click after this press, so here it is still open
useEventListener(hostWindow, 'pointerdown', (event: PointerEvent) => {
  const target = event.target as HTMLElement | null
  closedByPressOn = openAnchor && menuRef.value?.isOpen() && target && openAnchor.contains(target) ? openAnchor : null
}, { capture: true })
function openMenu(event: MouseEvent, items: ContextMenuItem[]) {
  // anchored to the whole control (a split button's both halves)
  const anchor = anchorOf(event.currentTarget as HTMLElement)
  if (closedByPressOn === anchor) {
    closedByPressOn = null
    menuRef.value?.hide()
    return
  }
  openAnchor = anchor
  const rect = anchor.getBoundingClientRect()
  menuItems.value = items
  void menuRef.value?.showAtPosition(rect.left, rect.bottom + 3, rect.right)
}
const component = (comp: object, props: Record<string, unknown>): ContextMenuItem => ({ type: 'component', component: markRaw(comp), props })
function openStyles(event: MouseEvent) {
  openMenu(event, [component(FastDocViewStyleList, { choices: styleChoices.value, current: f.paragraphStyle.value, onPick: f.applyStyle })])
}

/** Presses keep the focus in the text. */
function keepFocusInText(event: MouseEvent) {
  if (!(event.target as HTMLElement).closest('input')) event.preventDefault()
}

</script>

<template>
  <div class="fast-doc-view-format-bar" :class="{ embedded }" dir="rtl" :role="embedded ? 'group' : 'toolbar'" :aria-label="$t('fastDocView.formatBar.title')" @mousedown="keepFocusInText">
    <!-- paragraph style: the current one by name -->
    <div class="format-group">
      <button
        class="format-control style-picker"
        :title="$t('fastDocView.formatBar.paragraphStyle')"
        aria-haspopup="listbox"
        @click="openStyles"
      >
        <span class="style-picker-name" :class="`style-${formatting.paragraphStyle.value}`">{{ styleLabel(formatting.paragraphStyle.value) }}</span>
        <IconChevronDown12Regular class="chevron" />
      </button>
    </div>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.fast-doc-view-format-bar {
  --format-button-size: 30px;
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 38px;
  padding: 3px 10px;
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border-color);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--text-primary) 6%, transparent);
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: none;
  user-select: none;
}
.fast-doc-view-format-bar.embedded {
  min-height: 0;
  padding: 0;
  background: none;
  border-bottom: none;
  box-shadow: none;
  overflow: visible;
}
.format-group {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

/* ── Buttons: one size, hover / pressed / lit ── */
button {
  display: flex;
  align-items: center;
  justify-content: center;
  height: var(--format-button-size);
  border-radius: 4px;
  color: var(--text-primary);
  flex-shrink: 0;
  transition: background-color 80ms;
}
button svg {
  width: 18px;
  height: 18px;
}
button:active {
  background: color-mix(in srgb, var(--text-primary) 14%, transparent);
}
button:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -1px;
}
.chevron {
  width: 10px;
  height: 10px;
  opacity: 0.75;
}

/* ── Style picker: a field naming the current style, drawn in it ── */
.style-picker {
  justify-content: space-between;
  gap: 8px;
  width: 128px;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
}
.style-picker-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
}
.style-picker-name.style-Heading1,
.style-picker-name.style-Heading2,
.style-picker-name.style-Heading3 {
  font-weight: 700;
}
.style-picker-name.style-Heading1 { font-size: 14px; }
.style-picker-name.style-Heading2 { font-size: 13px; }

</style>
