<script setup lang="ts">
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { useThemeStore } from '@/theme/themeStore'
import SettingRow from './SettingRow.vue'
import SliderSetting from './SliderSetting.vue'
import ToggleGroup from './ToggleGroup.vue'
import ThemePicker from './ThemePicker.vue'
import ThemeBackgroundTintSlider from './ThemeBackgroundTintSlider.vue'
import ThemeTextBrightnessSlider from './ThemeTextBrightnessSlider.vue'
import UiLanguageToggle from './UiLanguageToggle.vue'
import { hasAppZoom } from '@/webview-host/bridge'
import { canSwitchTabMode, hasTabStrip } from '@/webview-host/tabMode'

const settings = useSettingsStore()
const { appZoom, tabsEnabled, newTabPage, scrollbarsHidden, showRecentlyOpened, showFrequentFolders, selectionToolbarEnabled } = storeToRefs(settings)

const themeStore = useThemeStore()
const { themePreset } = storeToRefs(themeStore)

const isDarkMode = computed(() => themePreset.value.includes('-dark'))

function applyDarkMode(value: boolean) {
  if (value !== isDarkMode.value) themeStore.toggleDarkMode()
}
</script>

<template>
  <!-- ── ערכת נושא ── -->
  <div data-section="section-theme" :data-section-label="$t('settings.theme.section')">
    <div id="section-theme" class="section-label">{{ $t('settings.theme.section') }}</div>

    <SettingRow id="nav-theme-picker" :data-nav-label="$t('settings.theme.section')" :label="$t('settings.theme.section')">
      <ThemePicker />
    </SettingRow>

    <ThemeBackgroundTintSlider id="nav-background-tint" :data-nav-label="$t('settings.theme.tintNav')" />

    <SettingRow id="nav-dark-mode" :data-nav-label="$t('settings.theme.darkMode')" :label="$t('settings.theme.darkMode')" :hint="$t('settings.theme.darkModeHint')">
      <ToggleGroup
        :model-value="isDarkMode"
        :options="[
          { label: $t('settings.theme.light'), value: false },
          { label: $t('settings.theme.dark'), value: true },
        ]"
        @update:model-value="applyDarkMode"
      />
    </SettingRow>

    <ThemeTextBrightnessSlider id="nav-text-brightness" :data-nav-label="$t('settings.theme.textBrightness')" />

    <SettingRow id="nav-scrollbars-hidden" :data-nav-label="$t('settings.theme.hideScrollbars')" :label="$t('settings.theme.hideScrollbars')" :hint="$t('settings.theme.hideScrollbarsHint')">
      <ToggleGroup
        v-model="scrollbarsHidden"
        :options="[
          { label: $t('settings.yes'), value: true },
          { label: $t('settings.no'), value: false },
        ]"
      />
    </SettingRow>

    <SliderSetting
      id="nav-app-zoom"
      :data-nav-label="$t('settings.theme.zoom')"
      :label="$t('settings.theme.zoom')"
      :model-value="hasAppZoom ? appZoom : 1"
      :disabled="!hasAppZoom"
      float-while-dragging
      @update:model-value="appZoom = $event"
      :min="0.5"
      :max="1.5"
      :step="0.05"
    />
  </div>

  <!-- ── אפליקציה ── -->
  <div data-section="section-app" :data-section-label="$t('settings.app.section')">
    <div id="section-app" class="section-label">{{ $t('settings.app.section') }}</div>

    <SettingRow id="nav-ui-language" :data-nav-label="$t('settings.app.uiLanguage')" :label="$t('settings.app.uiLanguage')" :hint="$t('settings.app.uiLanguageHint')">
      <UiLanguageToggle />
    </SettingRow>

    <!-- The desktop app always has tabs; Word's pane and the dev browser may turn them on. -->
    <SettingRow v-if="canSwitchTabMode" id="nav-tab-mode" :data-nav-label="$t('settings.app.tabMode')" :label="$t('settings.app.tabMode')" :hint="$t('settings.app.tabModeHint')">
      <ToggleGroup
        v-model="tabsEnabled"
        :options="[
          { label: $t('settings.app.tabModeSingle'), value: false },
          { label: $t('settings.app.tabModeMultiple'), value: true },
        ]"
      />
    </SettingRow>

    <SettingRow v-if="hasTabStrip()" id="nav-new-tab-page" :data-nav-label="$t('settings.app.newTab')" :label="$t('settings.app.newTab')" wrap>
      <ToggleGroup
        v-model="newTabPage"
        :options="[
          { label: $t('settings.app.newTabHome'), value: 'homepage' },
          { label: $t('settings.app.newTabOpenFile'), value: 'openfile' },
          { label: $t('settings.app.newTabHebrewBooks'), value: 'hebrewbooks' },
          { label: $t('settings.app.newTabSearch'), value: 'search' },
        ]"
      />
    </SettingRow>

    <SettingRow id="nav-show-recently-opened" :data-nav-label="$t('settings.app.recentNav')" :label="$t('settings.app.recent')" :hint="$t('settings.app.recentHint')">
      <ToggleGroup
        v-model="showRecentlyOpened"
        :options="[
          { label: $t('settings.yes'), value: true },
          { label: $t('settings.no'), value: false },
        ]"
      />
    </SettingRow>

    <SettingRow id="nav-show-frequent-folders" :data-nav-label="$t('settings.app.frequentNav')" :label="$t('settings.app.frequent')" :hint="$t('settings.app.frequentHint')">
      <ToggleGroup
        v-model="showFrequentFolders"
        :options="[
          { label: $t('settings.yes'), value: true },
          { label: $t('settings.no'), value: false },
        ]"
      />
    </SettingRow>

    <SettingRow id="nav-selection-toolbar" :data-nav-label="$t('settings.app.selectionToolbar')" :label="$t('settings.app.selectionToolbar')" :hint="$t('settings.app.selectionToolbarHint')">
      <ToggleGroup
        v-model="selectionToolbarEnabled"
        :options="[
          { label: $t('settings.yes'), value: true },
          { label: $t('settings.no'), value: false },
        ]"
      />
    </SettingRow>
  </div>
</template>

