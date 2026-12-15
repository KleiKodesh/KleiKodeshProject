<script setup lang="ts">
/** The Pages views' page-number dropdown: footer, or header (odd pages left, even right). Its "more" menu row: usePagesNumberChoices. */
import { IconNumberSymbol20Regular } from '@iconify-prerendered/vue-fluent'
import PdfIconDropdown from '@/features/pdf-reader/PdfIconDropdown.vue'
import { usePagesNumberChoices, type PagesNumberIcons } from './usePagesNumberChoices'

const props = defineProps<{ icons?: PagesNumberIcons }>()
const { options, value, select } = usePagesNumberChoices(props.icons)
</script>

<template>
  <PdfIconDropdown :menu-title="$t('components.pagedView.pagesNumberPlace')" :button-icon="icons?.button ?? IconNumberSymbol20Regular" :options="options" :value="value" @select="select" />
</template>
