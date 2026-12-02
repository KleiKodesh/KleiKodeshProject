<script setup lang="ts">
/**
 * The display-settings button in the BookView toolbar: opens a dropdown with the settings page's
 * font, size, weight and line settings (BookViewDisplaySettingsPanel). On a narrow toolbar the
 * same panel is a row of the "more" menu instead (moreMenuRow).
 */
import { ref } from 'vue'
import { IconTextFont20Regular } from '@iconify-prerendered/vue-fluent'
import ToolbarSplitDropdown from '@/components/ToolbarSplitDropdown.vue'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import BookViewDisplaySettingsPanel from './BookViewDisplaySettingsPanel.vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const dropdownRef = ref<InstanceType<typeof ToolbarSplitDropdown> | null>(null)

function open() {
  dropdownRef.value?.toggleOpen()
}

/** In the toolbar's "more" menu: a row that drills in, as every other dropdown's, and shows the panel. */
function moreMenuRow(): ContextMenuItem {
  return { type: 'submenu', label: t('bookView.toolbar.displaySettings'), icon: IconTextFont20Regular, items: [], component: BookViewDisplaySettingsPanel }
}
defineExpose({ moreMenuRow, open })
</script>

<template>
  <ToolbarSplitDropdown
    ref="dropdownRef"
    class="display-settings-combo"
    single
    wide
    :active="false"
    :main-title="$t('bookView.toolbar.displaySettings')"
    :options-title="$t('bookView.toolbar.displaySettings')"
    @toggle="open()"
  >
    <template #icon><IconTextFont20Regular /></template>
    <BookViewDisplaySettingsPanel />
  </ToolbarSplitDropdown>
</template>
