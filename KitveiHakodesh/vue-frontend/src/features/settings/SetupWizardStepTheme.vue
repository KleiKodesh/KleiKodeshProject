<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { hasAppZoom } from '@/webview-host/bridge'
import SettingRow from './SettingRow.vue'
import SliderSetting from './SliderSetting.vue'
import ThemePicker from './ThemePicker.vue'
import ThemeBackgroundTintSlider from './ThemeBackgroundTintSlider.vue'
import ThemeTextBrightnessSlider from './ThemeTextBrightnessSlider.vue'

const settings = useSettingsStore()
const { appZoom } = storeToRefs(settings)
</script>

<template>
  <SettingRow :label="$t('settings.theme.section')">
    <ThemePicker />
  </SettingRow>
  <ThemeBackgroundTintSlider />
  <ThemeTextBrightnessSlider />
  <SliderSetting
    :label="$t('settings.theme.zoom')"
    :model-value="hasAppZoom ? appZoom : 1"
    :disabled="!hasAppZoom"
    @update:model-value="appZoom = $event"
    :min="0.5"
    :max="1.5"
    :step="0.05"
  />
</template>

