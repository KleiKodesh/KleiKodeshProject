<script setup lang="ts">
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { useThemeStore } from '@/theme/themeStore'
import SettingRow from './SettingRow.vue'
import SliderSetting from './SliderSetting.vue'
import ToggleGroup from './ToggleGroup.vue'
import SettingsSwitchList from './SettingsSwitchList.vue'
import ThemePicker from './ThemePicker.vue'
import ThemeBackgroundTintSlider from './ThemeBackgroundTintSlider.vue'
import { useI18n } from 'vue-i18n'
import UiLanguageToggle from './UiLanguageToggle.vue'
import { hasNativeChromeTabs } from '@/webview-host/bridge'

const { t } = useI18n()

const settings = useSettingsStore()
const { appZoom, newTabPage, titleBarHiddenButtons, scrollbarsHidden, showRecentlyOpened, showFrequentFolders, selectionToolbarEnabled } = storeToRefs(settings)

const themeStore = useThemeStore()
const { themePreset } = storeToRefs(themeStore)

const isDarkMode = computed(() => themePreset.value.includes('-dark'))

function applyDarkMode(value: boolean) {
  if (value !== isDarkMode.value) themeStore.toggleDarkMode()
}

const TITLE_BAR_BUTTONS = computed(() => [
  { id: 'hamburger',      label: t('settings.titleBarButton.menu') },
  { id: 'theme-toggle',   label: t('settings.titleBarButton.theme') },
  { id: 'toolbar-toggle', label: t('settings.titleBarButton.bookToolbar') },
  { id: 'home',           label: t('settings.titleBarButton.home') },
  { id: 'workspaces',     label: t('settings.titleBarButton.workspaces') },
  { id: 'widgets',        label: t('settings.titleBarButton.widgets') },
  { id: 'split-view',     label: t('settings.titleBarButton.splitView') },
  { id: 'prev-tab',       label: t('settings.titleBarButton.back') },
  { id: 'next-tab',       label: t('settings.titleBarButton.forward') },
])

function isTitleBarButtonEnabled(buttonId: string): boolean {
  return !titleBarHiddenButtons.value.includes(buttonId)
}

function toggleTitleBarButton(buttonId: string) {
  const hidden = titleBarHiddenButtons.value
  const index = hidden.indexOf(buttonId)
  titleBarHiddenButtons.value = index === -1
    ? [...hidden, buttonId]
    : hidden.filter((id) => id !== buttonId)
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
      v-model="appZoom"
      float-while-dragging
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

    <!-- Only the desktop app opens new tabs (native Chrome tabs); the Word add-in and the dev browser have none. -->
    <SettingRow v-if="hasNativeChromeTabs" id="nav-new-tab-page" :data-nav-label="$t('settings.app.newTab')" :label="$t('settings.app.newTab')" wrap>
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

    <!-- A subsection: its title (and hint) on the page, then its own card of one switch row per button. -->
    <div id="nav-title-bar-buttons" class="settings-group-title" :data-nav-label="$t('settings.app.titleBarButtons')">{{ $t('settings.app.titleBarButtons') }}</div>
    <div class="settings-group-hint">{{ $t('settings.app.titleBarButtonsHint') }}</div>
    <SettingsSwitchList :items="TITLE_BAR_BUTTONS.map((b) => ({ value: b.id, label: b.label }))" :is-on="isTitleBarButtonEnabled" @toggle="toggleTitleBarButton" />
  </div>
</template>

