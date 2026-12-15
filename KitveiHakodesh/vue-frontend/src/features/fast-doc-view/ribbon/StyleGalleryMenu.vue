<script setup lang="ts">
/**
 * Home > Styles' expanded gallery (Word's More arrow) inside a ContextMenu row: every Quick Style as a tile drawn in its look,
 * the paragraph's style lit. Keeps the focus in the text.
 */
import { useI18n } from 'vue-i18n'
import type { FastDocViewQuickStyle } from '@/webview-host/notebooksApi'
import { quickStyleLabel, quickStyleLook } from '../useFastDocViewStyles'

defineProps<{
  gallery: FastDocViewQuickStyle[]
  current: FastDocViewQuickStyle | null
  onPick: (style: FastDocViewQuickStyle) => void
  onCreate: () => void
  /** A tile right-clicked: the style's own menu, in place of this one. */
  onMenu: (style: FastDocViewQuickStyle, event: MouseEvent) => void
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
</script>

<template>
  <div @mousedown.prevent>
    <div class="style-gallery-menu" role="listbox" data-test="ribbon-style-gallery-menu">
      <button
        v-for="style in gallery"
        :key="style.apply"
        class="style-gallery-tile"
        role="option"
        :class="{ current: current === style }"
        :aria-selected="current === style"
        :data-style="style.apply"
        @click="onPick(style); emit('close')"
        @contextmenu.prevent.stop="emit('close'); onMenu(style, $event)"
      >
        <span class="style-gallery-sample" :style="quickStyleLook(style, 14)">{{ t('fastDocView.stylesGroup.sample') }}</span>
        <span class="style-gallery-name">{{ quickStyleLabel(t, style) }}</span>
      </button>
    </div>
    <button class="style-gallery-create" data-test="ribbon-style-create" @click="onCreate(); emit('close')">{{ t('fastDocView.stylesGroup.create') }}</button>
  </div>
</template>

<style scoped>
.style-gallery-menu {
  display: grid;
  /* five in a row; fewer, on more rows, in a window narrower than that */
  grid-template-columns: repeat(auto-fill, minmax(80px, 1fr));
  width: min(438px, calc(100vw - 16px));
  box-sizing: border-box;
  gap: 2px;
  padding: 4px;
}
.style-gallery-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 58px;
  padding: 2px 4px;
  border: 1px solid transparent;
  border-radius: 4px;
  color: var(--text-primary);
  overflow: hidden;
}
.style-gallery-tile:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
.style-gallery-tile.current {
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
  border-color: color-mix(in srgb, var(--accent-color) 55%, transparent);
}
.style-gallery-sample {
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  line-height: 1.25;
}
.style-gallery-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-secondary);
}
.style-gallery-create {
  display: block;
  width: calc(100% - 8px);
  margin: 0 4px 4px;
  padding: 6px 8px;
  border-radius: 4px;
  text-align: start;
  font-size: 12px;
  color: var(--text-primary);
}
.style-gallery-create:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
</style>
