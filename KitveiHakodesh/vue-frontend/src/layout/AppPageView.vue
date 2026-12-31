<script setup lang="ts">
import { computed } from 'vue'
import { APP_PAGES } from './appPages'
import { useAppShellPane } from '@/composables/useAppShellPane'
import { useAppWindowKey } from '@/composables/appWindow'

// This window's active tab (an extra app window shows its own, appWindow.ts).
const pane = useAppShellPane()
const activeTab = pane.activeTab
const activeTabId = pane.activeTabId
const route = computed(() => activeTab.value.route)

// The desktop app's own window only hosts the page and holds no tabs (tabStore isPageHost): without a tab
// of its own the pane would fall back to the active tab of another window and draw that page a second
// time, in the hidden window - every file fetched twice, every page rendered twice.
const windowKey = useAppWindowKey()
const drawsNothing = computed(() => windowKey === '' && !!window.__khsPageHost && pane.tabs.value.length === 0)

// Remount key for pages that read their target once at setup (they don't watch
// for in-place changes). Book view reads bookId once, so switching to a
// DIFFERENT book on the SAME tab (e.g. picking a result from the address bar
// while already in book view) must force a remount — include bookId in the key.
// Other keyed routes just key by tab id.
// navNonce covers the same-book case: jumping to a different position within the
// book already open (a recents row, Back, a catalog TOC hit) leaves bookId
// unchanged, so the caller bumps the nonce to force the remount.
const pageKey = computed(() => {
  const r = route.value
  if (r === '/book-view') {
    const t = activeTab.value
    return `${activeTabId.value}:${t.bookId ?? ''}:${t.navNonce ?? ''}`
  }
  // Home is keyed for the same reason: its search box is a local ref, so without a
  // key two home tabs in a pane share one typed query (the component never remounts).
  if (r === '/' || r === '/search' || r === '/widget') return activeTabId.value
  // The HTML viewer binds its tab id (title, saved scroll) once at setup: each HTML tab its own instance.
  if (r === '/html-view') return activeTabId.value
  // FastDocView reads its file once at setup: another file on the same tab remounts it, and so does another
  // search hit in the same file (the nonce).
  // A PDF tab given another document in place (an edition picked again into a split tab's second
  // pane) carries a nonce: the reader starts over on the new file.
  if (r === '/file-explorer') return activeTabId.value
  if (r === '/pdf-view') return `${activeTabId.value}:${activeTab.value.navNonce ?? ''}`
  if (r === '/fast-doc-view') return `${activeTabId.value}:${activeTab.value.localFilePath ?? ''}:${activeTab.value.navNonce ?? ''}`
  return undefined
})

const pages = APP_PAGES
</script>

<template>
  <component
    :is="pages[route]"
    v-if="!drawsNothing"
    :key="pageKey"
  />
</template>
