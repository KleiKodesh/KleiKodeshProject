<script setup lang="ts">
/**
 * A card of option rows inside a dialog, drawn as the settings page draws its cards: a soft fill, 12px corners, rows
 * parted by space. Put the settings page's own row components in it (SettingRow, ToggleGroup, SliderSetting,
 * AppSelect): the card switches them to their settings-page look. Narrow windows: labels and controls wrap, segmented
 * choices share the width and their labels wrap, nothing grows wider than the card.
 */
import { provideSettingsCardStyle } from '@/features/settings/settingsCardStyle'

provideSettingsCardStyle()
</script>

<template>
  <div class="dlg-option-card"><slot /></div>
</template>

<style scoped>
.dlg-option-card {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  border-radius: 12px;
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}
.dlg-option-card > :deep(.setting-row-item) { flex-shrink: 0; min-height: 52px; padding: 8px 18px; box-sizing: border-box; }
.dlg-option-card :deep(.card-row-text), .dlg-option-card :deep(.card-slider-text) { flex-basis: 140px; }
.dlg-option-card :deep(.card-slider-control) { min-width: 0; flex: 1 1 160px; }
.dlg-option-card :deep(.setting-control) { min-width: 0; max-width: 100%; flex-shrink: 1; }
.dlg-option-card :deep(.segmented) { grid-auto-columns: minmax(0, 1fr); max-width: 100%; min-width: 0; }
.dlg-option-card :deep(.segmented .segment) { min-width: 0; padding: 4px 8px; white-space: normal; overflow-wrap: anywhere; line-height: 1.2; height: auto; min-height: 28px; }
@media (max-width: 360px) { .dlg-option-card > :deep(.setting-row-item) { padding: 8px 10px; } }
</style>
