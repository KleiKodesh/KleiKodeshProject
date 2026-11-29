<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import SideBarBookmarks from '@/components/sideBar/SideBarBookmarks.vue'
import type { BookBookmark } from '@/stores/bookBookmarks'

/**
 * The PDF's bookmarks tab: the readers' shared one (SideBarBookmarks), keyed `pdf:<path>`. A new
 * bookmark marks the top of the view (page + point), named by its page.
 */
const props = defineProps<{
  owner: string
  pageNumber: number
  /** Where the view is now: page and the y (PDF units) at the top of the view. */
  readLocation: () => { pageNumber: number; top?: number } | null
  /** A page's label for display (page labels when the document has them). */
  labelOf?: (n: number) => string
}>()
const emit = defineEmits<{ select: [bookmark: BookBookmark] }>()
const { t } = useI18n()

function create(): BookBookmark | null {
  const loc = props.readLocation()
  if (!loc) return null
  const label = t('pdfReader.panel.page', { n: props.labelOf?.(loc.pageNumber) ?? loc.pageNumber })
  return { id: Date.now(), lineId: loc.pageNumber, lineIndex: loc.pageNumber - 1, pdfTop: loc.top, label, tocPath: label }
}

const list = ref<InstanceType<typeof SideBarBookmarks> | null>(null)
defineExpose({ add: () => list.value?.add() })
</script>

<template>
  <SideBarBookmarks
    ref="list"
    :owner="owner"
    :create="create"
    :is-current="(b) => b.lineId === pageNumber"
    :empty-text="$t('pdfReader.panel.noBookmarks')"
    @select="emit('select', $event)"
  />
</template>
