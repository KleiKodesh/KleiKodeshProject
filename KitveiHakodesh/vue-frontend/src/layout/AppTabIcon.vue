<script lang="ts">
import { ref } from 'vue'

/** Favicons that failed to load fall back to the globe (shared by every strip and list). */
const brokenFavicons = ref(new Set<string>())
</script>

<script setup lang="ts">
/** A tab's 16px icon: the same glyph the in-page lists show for it. Strip and tab list share it. */
import { computed, type Component } from 'vue'
import OtzariaAddinIcon from '@/features/websites/OtzariaAddinIcon.vue'
import { faviconUrl } from '@/features/websites/websitesList'
import { findWidgetItem } from '@/features/widgets/widgetItems'
import type { WidgetId } from '@/features/widgets/widgetWindowStore'
import type { Tab } from '@/stores/tabStore'
import { documentIcon, iconKeyForEntry, isDocumentIconKey } from '@/utils/documentIcons'

const props = defineProps<{ tab: Tab }>()

type TabIcon =
  | { kind: 'component'; component: Component; color?: string }
  | { kind: 'addin'; path: string }
  | { kind: 'favicon'; url: string }

const icon = computed<TabIcon>(() => {
  const tab = props.tab
  if (tab.route === '/widget' && tab.widgetId && !isDocumentIconKey(tab.widgetId)) {
    const item = findWidgetItem(tab.widgetId as WidgetId)
    if (item) return { kind: 'component', component: item.icon, color: item.color }
  }
  if (tab.route === '/html-view' && tab.isOtzariaAddin && tab.localFilePath) return { kind: 'addin', path: tab.localFilePath }
  if (tab.route === '/web-view' && tab.webUrl) return { kind: 'favicon', url: faviconUrl(tab.webUrl) }
  const key = tab.route === '/widget' && tab.widgetId && isDocumentIconKey(tab.widgetId) ? tab.widgetId : iconKeyForEntry(tab)
  const doc = documentIcon(key)
  return { kind: 'component', component: doc.icon20, color: doc.color || undefined }
})

const globe = documentIcon('globe')
</script>

<template>
  <OtzariaAddinIcon v-if="icon.kind === 'addin'" :path="icon.path" :size="16" class="app-tab-icon" />
  <img
    v-else-if="icon.kind === 'favicon' && !brokenFavicons.has(icon.url)"
    :src="icon.url"
    class="app-tab-icon"
    alt=""
    @error="brokenFavicons.add(icon.url)"
  >
  <component :is="globe.icon20" v-else-if="icon.kind === 'favicon'" class="app-tab-icon" :style="{ color: globe.color }" />
  <component :is="icon.component" v-else class="app-tab-icon" :style="icon.color ? { color: icon.color } : undefined" />
</template>

<style scoped>
.app-tab-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  object-fit: contain;
}
</style>
