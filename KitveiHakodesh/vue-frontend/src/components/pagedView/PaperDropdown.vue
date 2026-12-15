<script setup lang="ts">
/**
 * The paper dropdown of the readers' toolbars (the Pages views, the PDF reader): the theme's colours, white, or a custom
 * colour from the swatch row at the menu's foot (live). The "more" menu's row for the same choice: usePaperChoices.
 */
import type { Component } from 'vue'
import { IconColor20Regular } from '@iconify-prerendered/vue-fluent'
import PdfIconDropdown from '@/features/pdf-reader/PdfIconDropdown.vue'
import { usePaperChoices } from './usePaperChoices'

const props = defineProps<{
  /** 'theme', 'white' or a custom colour ("#rrggbb"). */
  value: string
  /** The button's icon in place of the usual one. */
  buttonIcon?: Component
}>()
const emit = defineEmits<{ select: [paper: string] }>()
const { options, extraItems } = usePaperChoices(() => props.value, paper => emit('select', paper))
</script>

<template>
  <PdfIconDropdown :menu-title="$t('components.pagedView.paper')" :button-icon="buttonIcon ?? IconColor20Regular" :options="options" :extra-items="extraItems" :value="value" @select="emit('select', $event)" />
</template>
