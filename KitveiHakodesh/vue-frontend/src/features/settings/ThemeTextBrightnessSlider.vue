<script setup lang="ts">
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { useThemeStore } from '@/theme/themeStore'
import { TEXT_BRIGHTNESS_MIN, TEXT_BRIGHTNESS_MAX, TEXT_BRIGHTNESS_DEFAULT, getTheme } from '@/theme/themes'
import SliderSetting from './SliderSetting.vue'

// One slider for the settings page and the setup wizard: how bright the text of dark
// themes is (see dimThemeText). Hidden in light themes, where it does nothing.
const { textBrightness, themePreset } = storeToRefs(useThemeStore())
const isDark = computed(() => !!getTheme(themePreset.value)?.isDark)

const { t } = useI18n()

function formatBrightness(value: number): string {
  if (value === TEXT_BRIGHTNESS_DEFAULT) return t('settings.tint.asTheme')
  if (value === TEXT_BRIGHTNESS_MIN) return t('settings.textBrightness.dimmest')
  return `${value}%`
}
</script>

<template>
  <SliderSetting
    v-if="isDark"
    :label="$t('settings.theme.textBrightness')"
    v-model="textBrightness"
    :min="TEXT_BRIGHTNESS_MIN"
    :max="TEXT_BRIGHTNESS_MAX"
    :step="5"
    :format-value="formatBrightness"
    :hint="$t('settings.textBrightness.hint')"
  />
</template>
