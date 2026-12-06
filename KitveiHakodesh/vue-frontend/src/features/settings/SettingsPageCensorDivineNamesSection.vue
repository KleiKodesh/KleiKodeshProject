<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import {
  DIVINE_NAME_MODE_OPTIONS,
  ELOKIM_MODE_OPTIONS,
  OTHER_NAME_OPTIONS,
  type OtherNameKey,
} from '@/utils/censorDivineNames'
import SettingRow from './SettingRow.vue'
import ToggleGroup from './ToggleGroup.vue'
import SettingsSwitchList from './SettingsSwitchList.vue'

const settings = useSettingsStore()
const { divineNameMode, elokimMode, otherNamesSelected } = storeToRefs(settings)

function isOtherNameCensored(key: OtherNameKey): boolean {
  return otherNamesSelected.value.includes(key)
}

function toggleOtherName(key: OtherNameKey) {
  const selected = otherNamesSelected.value
  otherNamesSelected.value = selected.includes(key)
    ? selected.filter((k) => k !== key)
    : [...selected, key]
}
</script>

<template>
  <!-- ── כיסוי שם ה' ── -->
  <div data-section="section-censor-divine-names" :data-section-label="$t('settings.censor.section')">
    <div id="section-censor-divine-names" class="section-label">{{ $t('settings.censor.section') }}</div>

    <SettingRow
      id="nav-censor-divine-names"
      :data-nav-label="$t('settings.censor.section')"
      :label="$t('settings.censor.main')"
      :hint="$t('settings.censor.mainHint')"
      wrap
    >
      <ToggleGroup v-model="divineNameMode" :options="[...DIVINE_NAME_MODE_OPTIONS]" />
    </SettingRow>

    <SettingRow
      v-if="divineNameMode !== 'none'"
      id="nav-censor-elokim"
      :data-nav-label="$t('settings.censor.elokimNav')"
      :label="$t('settings.censor.elokim')"
      :hint="$t('settings.censor.elokimHint')"
      wrap
    >
      <ToggleGroup v-model="elokimMode" :options="[...ELOKIM_MODE_OPTIONS]" />
    </SettingRow>

    <!-- A subsection: its title (and hint) on the page, then its own card of switch rows. -->
    <div
      v-if="divineNameMode !== 'none'"
      id="nav-censor-other-names"
      class="settings-group-title"
      :data-nav-label="$t('settings.censor.other')"
    >{{ $t('settings.censor.other') }}</div>
    <div v-if="divineNameMode !== 'none'" class="settings-group-hint">{{ $t('settings.censor.otherHint') }}</div>
    <SettingsSwitchList
      v-if="divineNameMode !== 'none'"
      :items="OTHER_NAME_OPTIONS"
      :is-on="isOtherNameCensored"
      @toggle="toggleOtherName"
    />
  </div>
</template>

