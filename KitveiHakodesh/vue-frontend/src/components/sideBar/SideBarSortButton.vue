<script setup lang="ts" generic="Order extends string">
import { computed, ref } from 'vue'
import { IconArrowSort20Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'

/**
 * A side bar tab's sort button (in its search bar's pill, class="pill-btn"): the full-text search
 * page's sort icon, opening the app's dropdown (ContextMenu) of the orders - the chosen one checked.
 */
const props = defineProps<{ options: readonly { value: Order; label: string }[]; title: string }>()
const order = defineModel<Order>({ required: true })

const menu = ref<InstanceType<typeof ContextMenu> | null>(null)
const items = computed<ContextMenuItem[]>(() => props.options.map((option) => ({
  type: 'checkbox',
  label: option.label,
  checked: option.value === order.value,
  onChange: () => {
    order.value = option.value
    menu.value?.hide()
  },
})))
function open(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  // A hair below the button (3px), as the toolbars' dropdowns.
  void menu.value?.showAtPosition(rect.left, rect.bottom + 3, rect.right)
}
</script>

<template>
  <button type="button" class="pill-btn" :title="title" :aria-label="title" @mousedown.prevent @click="open">
    <IconArrowSort20Regular />
  </button>
  <ContextMenu ref="menu" :items="items" />
</template>
