<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { IconDesktop20Regular, IconChevronLeft16Regular, IconDismiss16Regular, IconSearch20Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import TopSearchBar from '@/components/TopSearchBar.vue'
import { explorerList, explorerPlaces } from '@/webview-host/fileExplorerApi'
import { joinPath, samePath } from './explorerPaths'
import { reportFailure } from './reportFailure'

/**
 * The side panel's top bar, as the catalog's (BookCatalogTitleBar): one pill, which shows the path or, pressed beside it, the search
 * field. The field is always there and holds the focus, so that letters typed start a search and the arrows go through the list.
 */
const props = defineProps<{ crumbs: { name: string; path: string }[] }>()
const emit = defineEmits<{ open: [string]; keys: [KeyboardEvent] }>()
const query = defineModel<string>('query', { required: true })

const editing = ref(false)
const showSearch = computed(() => editing.value || !!query.value)
const field = ref<HTMLInputElement | null>(null)
const focus = () => field.value?.focus({ preventScroll: true })
function openSearch() {
  editing.value = true
  focus()
}
const onBlur = () => { if (!query.value) editing.value = false }
function onKeydown(event: KeyboardEvent) {
  if (event.code === 'Escape' && !query.value) editing.value = false
  emit('keys', event)
}
const showPath = () => { editing.value = false }
defineExpose({ focus, openSearch, showPath })

// The open folder is the end of the path: that end is in sight.
const trail = ref<HTMLElement | null>(null)
const showEnd = () => void nextTick(() => trail.value?.lastElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
watch([() => props.crumbs, showSearch], showEnd, { immediate: true })

// ── A chevron lists the folders inside the step before it ──
const menu = ref<InstanceType<typeof ContextMenu> | null>(null)
const inside = shallowRef<ContextMenuItem[]>([])
async function showInside(folder: string, next: string, event: MouseEvent) {
  const button = (event.currentTarget as HTMLElement).getBoundingClientRect()
  try {
    let folders: { name: string; path: string }[]
    if (!folder) folders = (await explorerPlaces()).filter((place) => place.kind === 'drive')
    else {
      const listing = await explorerList(folder)
      // As in the list: without the folders which hold nothing the app opens, unless the index takes its time.
      const empty = await Promise.race([listing.emptyFolders, new Promise<undefined>((done) => setTimeout(done, 150))])
      folders = listing.entries.filter((entry) => entry.isFolder && !empty?.has(entry.name)).map((entry) => ({ name: entry.name, path: joinPath(folder, entry.name) }))
    }
    if (!folders.length) return
    inside.value = folders.map((one) => ({ type: 'checkbox', label: `\u2068${one.name}\u2069`, checked: samePath(one.path, next), onChange: () => { menu.value?.hide(); emit('open', one.path) } }))
    await nextTick()
    await menu.value?.showAtPosition(button.left, button.bottom + 2, button.right)
  } catch (err) { reportFailure(err) }
}
</script>

<template>
  <TopSearchBar gap="4px">
    <template #left>
      <button class="pill-btn" data-testid="panel-home" :title="$t('fileExplorer.thisPc')" @mousedown.prevent @click="emit('open', '')"><IconDesktop20Regular /></button>
    </template>
    <div class="middle" :class="{ 'is-hidden': !showSearch }">
      <input ref="field" v-model="query" type="text" :placeholder="$t('fileExplorer.search')" :aria-label="$t('fileExplorer.search')" spellcheck="false" autocomplete="off" @keydown="onKeydown" @blur="onBlur" />
      <button v-if="query" class="pill-btn" :title="$t('fileExplorer.clearSearch')" @mousedown.prevent @click="query = ''"><IconDismiss16Regular /></button>
      <IconSearch20Regular v-else class="search-icon" />
    </div>
    <div v-show="!showSearch" class="middle path" data-testid="panel-path" @mousedown.prevent @click="openSearch">
      <nav ref="trail" class="trail">
        <template v-for="(crumb, i) in crumbs" :key="crumb.path">
          <button class="chevron" :title="$t('bookCatalog.breadcrumb.showFolders')" @click.stop="showInside(crumbs[i - 1]?.path ?? '', crumb.path, $event)"><IconChevronLeft16Regular class="dir-icon" /></button>
          <button class="crumb" :class="{ active: i === crumbs.length - 1 }" :title="crumb.path" @click.stop="emit('open', crumb.path)"><bdi>{{ crumb.name }}</bdi></button>
        </template>
        <span v-if="!crumbs.length" class="crumb active">{{ $t('fileExplorer.thisPc') }}</span>
      </nav>
      <IconSearch20Regular class="search-icon" />
    </div>
  </TopSearchBar>
  <ContextMenu ref="menu" :items="inside" />
</template>

<style scoped>
.middle {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
}
.middle input {
  flex: 1;
  min-width: 0;
  font-size: var(--page-search-font, 13px);
}
/* Not shown, but it keeps the focus. */
.middle.is-hidden {
  flex: 0 0 0;
  width: 0;
  opacity: 0;
  overflow: hidden;
  pointer-events: none;
}
.path {
  cursor: text;
}
.search-icon {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  margin-inline: auto 5px;
  color: var(--text-secondary);
}
.trail {
  display: flex;
  align-items: center;
  flex: 0 1 auto;
  min-width: 0;
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.crumb {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  height: 22px;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 13px;
  white-space: nowrap;
  color: var(--text-secondary);
}
.crumb:hover,
.crumb.active {
  color: var(--text-primary);
}
.crumb.active {
  pointer-events: none;
}
.chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 18px;
  height: 22px;
  border-radius: 4px;
  color: var(--text-secondary);
  opacity: 0.6;
}
.chevron:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
</style>
