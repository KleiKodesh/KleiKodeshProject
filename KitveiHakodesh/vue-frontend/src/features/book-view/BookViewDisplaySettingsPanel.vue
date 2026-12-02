<script setup lang="ts">
/**
 * The body of the display-settings control: the settings page's font, size, weight and line
 * settings (FontDisplaySettings, same store values) for the lines view and the commentary view,
 * switched by a toggle at the top. Shown in the toolbar dropdown and, when the toolbar is too
 * narrow, as a row of its "more" menu.
 */
import { ref } from 'vue'
import { storeToRefs } from 'pinia'
import FontDisplaySettings from '@/features/settings/FontDisplaySettings.vue'
import ToggleGroup from '@/features/settings/ToggleGroup.vue'
import {
  useSettingsStore,
  DEFAULT_HEADER_FONT_FAMILY,
  DEFAULT_TEXT_FONT_FAMILY,
  DEFAULT_TEAMIM_FONT_FAMILY,
} from '@/stores/settingsStore'

const target = ref<'lines' | 'commentary'>('lines')

const {
  headerFont, textFont, teamimTextFont, fontSize, fontWeight, linePadding, fixedLineHeight,
  commentaryHeaderFont, commentaryTextFont, commentaryFontSize, commentaryFontWeight, commentaryLinePadding,
} = storeToRefs(useSettingsStore())
</script>

<template>
  <div class="display-settings-body" @click.stop @mousedown.stop>
    <ToggleGroup
      v-model="target"
      :options="[
        { label: $t('bookView.toolbar.displayLines'), value: 'lines' },
        { label: $t('bookView.toolbar.displayCommentary'), value: 'commentary' },
      ]"
    />
    <FontDisplaySettings
      v-if="target === 'lines'"
      v-model:header-font="headerFont"
      v-model:text-font="textFont"
      v-model:teamim-text-font="teamimTextFont"
      v-model:font-size="fontSize"
      v-model:font-weight="fontWeight"
      v-model:line-padding="linePadding"
      v-model:fixed-line-height="fixedLineHeight"
      show-fixed-line-height
      show-teamim-font
      :default-header-font="DEFAULT_HEADER_FONT_FAMILY"
      :default-text-font="DEFAULT_TEXT_FONT_FAMILY"
      :default-teamim-font="DEFAULT_TEAMIM_FONT_FAMILY"
    />
    <FontDisplaySettings
      v-else
      for-commentary
      v-model:header-font="commentaryHeaderFont"
      v-model:text-font="commentaryTextFont"
      v-model:font-size="commentaryFontSize"
      v-model:font-weight="commentaryFontWeight"
      v-model:line-padding="commentaryLinePadding"
      :default-header-font="DEFAULT_HEADER_FONT_FAMILY"
      :default-text-font="DEFAULT_TEXT_FONT_FAMILY"
    />
  </div>
</template>

<style scoped>
/* the two targets (and every toggle inside) always share one row */
.display-settings-body :deep(.toggle-group) {
  grid-template-columns: none;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
}
/* rows keep their settings-page bottom margin; drop it on the last one */
.display-settings-body :deep(.setting-row) {
  margin-bottom: 8px;
}
.display-settings-body :deep(.setting-row:last-child) {
  margin-bottom: 0;
}
/* the look of the other dropdowns' rows: 12px text, 10px side padding, 180-300px wide */
.display-settings-body {
  padding: 6px 10px;
  width: 240px;
  font-size: 12px;
  color: var(--text-primary);
  white-space: normal;
  cursor: default;
}
</style>
