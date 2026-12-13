<script setup lang="ts">
import SettingsPageCensorDivineNamesSection from './SettingsPageCensorDivineNamesSection.vue'
</script>

<template>
  <!-- The settings-page section, reused as-is. Its own section label is hidden: the
       wizard header already carries the title. -->
  <div class="divine-names-step">
    <SettingsPageCensorDivineNamesSection />
  </div>
</template>

<style scoped>
.divine-names-step :deep(.section-label) {
  display: none;
}
/* The settings page's header style (settingsCards.css) is scoped to .settings-page;
   the wizard is not one, so give the group title the same look and room here -
   without it the hint's -8px margin slides over the title. */
.divine-names-step :deep(.settings-group-title) {
  padding-inline: 4px;
  padding-bottom: 14px;
  font-size: 14px;
  font-weight: 700;
  line-height: 20px;
  color: var(--text-primary);
}
</style>
