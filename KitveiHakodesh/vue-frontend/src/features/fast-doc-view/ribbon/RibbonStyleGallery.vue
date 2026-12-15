<script setup lang="ts">
/**
 * The styles on Home, as Word's: the Quick Style gallery (the document's primary paragraph styles, each a tile drawn in its look) with
 * the paragraph's style lit; a press puts the style on every paragraph the selection touches (one edit, one undo step). The
 * arrow opens the whole gallery; a right click on a style: update it to match the selection, rename it, delete it. Clear Formatting is TextGroup's.
 */
import { computed, markRaw, nextTick, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconChevronDown12Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu from '@/components/ContextMenu.vue'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import type { FastDocViewQuickStyle } from '@/webview-host/notebooksApi'
import { useRibbonContext, useRibbonMenu, useRibbonSingleRow } from './fastDocViewRibbon'
import { useRibbonStep } from './ribbonOverflow'
import { quickStyleLabel, quickStyleLook, type FastDocViewStyleTarget } from '../useFastDocViewStyles'
import StyleGalleryMenu from './StyleGalleryMenu.vue'
import StyleNameDialog from './StyleNameDialog.vue'

/** Tiles shown in the ribbon row; the rest behind the arrow (Word shows as many as the window's width allows). */
const SHOWN = 6
/** Tiles given up one by one as the ribbon narrows: three after the least used buttons (5) and before the other sections (15, 20), the rest after them; at the end only the arrow stays. */
const narrower = [10, 11, 12, 40, 41, 100].map((order) => useRibbonStep(order))
const shownCount = computed(() => SHOWN - narrower.filter((given) => given.value).length)
/** The keys of the notebook's own styles (Ctrl+Shift+N, Ctrl+Alt+1-3), shown in the tile's tooltip. */
const STYLE_KEYS: Record<string, string> = {
  Normal: 'doc.format.normal', Heading1: 'doc.format.heading1', Heading2: 'doc.format.heading2', Heading3: 'doc.format.heading3',
  'heading 1': 'doc.format.heading1', 'heading 2': 'doc.format.heading2', 'heading 3': 'doc.format.heading3',
}

const styles = useRibbonContext().styles
const singleRow = useRibbonSingleRow()
const shortcuts = useShortcutsStore()
const { t } = useI18n()
const { menuRef, menuItems, openMenu } = useRibbonMenu()

/** The row's tiles: the first ones, and the paragraph's style in place of the last when it is further down (as Word scrolls to it). */
const shownTiles = computed<FastDocViewQuickStyle[]>(() => {
  const gallery = styles?.gallery.value ?? []
  const first = gallery.slice(0, shownCount.value)
  const current = styles?.current.value
  return current && first.length && !first.includes(current) && first.length === shownCount.value ? [...first.slice(0, shownCount.value - 1), current] : first
})

function title(style: FastDocViewQuickStyle): string {
  const label = quickStyleLabel(t, style)
  const id = STYLE_KEYS[style.apply] ?? (style.name.toLowerCase() === 'normal' ? 'doc.format.normal' : undefined)
  const keys = id ? shortcuts.textFor(id) : ''
  return keys ? `${label} (${keys})` : label
}

function openGallery(event: MouseEvent) {
  if (!styles) return
  openMenu(event, [{
    type: 'component', component: markRaw(StyleGalleryMenu),
    props: { gallery: styles.gallery.value, current: styles.current.value, onPick: (style: FastDocViewQuickStyle) => styles.apply(style), onCreate: () => openNaming(null), onMenu: openStyleMenu },
  }])
}

// A style's own menu (Word's right click). Word's own styles are updated only
const { menuRef: styleMenuRef, menuItems: styleMenuItems, openMenuAt } = useRibbonMenu()
async function openStyleMenu(style: FastDocViewQuickStyle, event: MouseEvent) {
  if (!styles) return
  const target = styles.captureTarget()
  const items = [
    { label: t('fastDocView.stylesGroup.update', { name: quickStyleLabel(t, style) }), action: () => styles.update(style, target) },
    ...(style.isCustom && style.id ? [
      { label: t('fastDocView.stylesGroup.rename'), action: () => openNaming(style) },
      { label: t('fastDocView.stylesGroup.delete'), action: () => styles.remove(style, target) },
    ] : []),
  ]
  await nextTick()      // the gallery's menu closes first
  openMenuAt(event, items)
}

// Create a Style, or rename one: the selection taken before the name's dialog gets the focus
let createTarget: FastDocViewStyleTarget | null = null
const naming = ref(false)
const renamed = shallowRef<FastDocViewQuickStyle | null>(null)
const takenNames = computed(() => (styles?.gallery.value ?? []).filter((style) => style !== renamed.value).flatMap((style) => [style.name, style.apply, quickStyleLabel(t, style)]))
function openNaming(renaming: FastDocViewQuickStyle | null) {
  renamed.value = renaming
  createTarget = styles?.captureTarget() ?? null
  naming.value = true
}
async function cancelCreate() {
  naming.value = false
  await nextTick()      // the dialog gives the focus back first
  styles?.restore(createTarget)
}
function create(name: string) {
  naming.value = false
  if (renamed.value) styles?.rename(renamed.value, name, createTarget)
  else styles?.create(name, createTarget)
}
</script>

<template>
  <div v-if="styles" class="styles-group">
    <div v-if="singleRow" class="ribbon-field style-combo" :title="$t('fastDocView.stylesGroup.more')" data-test="ribbon-style-combo">
      <button class="style-combo-name" aria-haspopup="listbox" @click="openGallery">{{ styles.current.value ? quickStyleLabel(t, styles.current.value) : '' }}</button>
      <button class="ribbon-split-arrow style-combo-arrow" :title="$t('fastDocView.stylesGroup.more')" aria-haspopup="listbox" data-test="ribbon-style-more" @click="openGallery"><IconChevronDown12Regular /></button>
    </div>
    <div v-else class="ribbon-field style-gallery" role="listbox" :aria-label="$t('fastDocView.stylesGroup.gallery')" data-test="ribbon-style-gallery">
      <button
        v-for="style in shownTiles"
        :key="style.apply"
        class="style-tile"
        role="option"
        :class="{ active: styles.current.value === style }"
        :aria-selected="styles.current.value === style"
        :title="title(style)"
        :data-style="style.apply"
        data-test="ribbon-style"
        @click="styles.apply(style)"
        @contextmenu.prevent.stop="openStyleMenu(style, $event)"
      >
        <span class="style-sample" :style="quickStyleLook(style, 13)">{{ $t('fastDocView.stylesGroup.sample') }}</span>
        <span class="style-name">{{ quickStyleLabel(t, style) }}</span>
      </button>
      <button class="style-more" :title="$t('fastDocView.stylesGroup.more')" aria-haspopup="listbox" data-test="ribbon-style-more" @click="openGallery">
        <IconChevronDown12Regular />
      </button>
    </div>
    <ContextMenu ref="menuRef" :items="menuItems" />
    <ContextMenu ref="styleMenuRef" :items="styleMenuItems" />
    <StyleNameDialog v-if="naming" :taken="takenNames" :renaming="renamed?.name" @create="create" @close="cancelCreate" />
  </div>
</template>

<style scoped>
/* a line before and after the styles, as between the other tabs' groups */
.styles-group { display: flex; align-items: center; margin-inline: 4px; padding-inline: 4px; border-inline: 1px solid var(--border-color); }
.style-combo.ribbon-field { display: flex; align-items: stretch; height: 24px; }
.style-combo-name {
  width: 110px;
  padding: 0 6px;
  overflow: hidden;
  text-align: start;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-primary);
}
.style-combo .style-combo-arrow { height: auto; border-inline-start: 1px solid var(--border-color); }
.style-gallery.ribbon-field {
  display: flex;
  align-items: stretch;
  height: 56px;
  padding: 1px;
  gap: 1px;
}
.style-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 64px;
  padding: 0 3px;
  border: 1px solid transparent;
  border-radius: 3px;
  color: var(--text-primary);
  overflow: hidden;
}
.style-tile:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
.style-tile.active {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.style-sample {
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  line-height: 1.25;
}
.style-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--text-secondary);
}
.style-more {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  border-inline-start: 1px solid var(--border-color);
  color: var(--text-primary);
}
.style-more:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
</style>
