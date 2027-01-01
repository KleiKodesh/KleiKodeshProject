<script setup lang="ts">
import { defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useEventListener } from '@vueuse/core'
import AlertDialog from '@/components/AlertDialog.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ContextMenu from '@/components/ContextMenu.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { fileSystemSearchWarmup } from '@/webview-host/bridge'
import FilePickerAddressBar from './FilePickerAddressBar.vue'
import FilePickerBottomBar from './FilePickerBottomBar.vue'
import FilePickerCommandLine from './FilePickerCommandLine.vue'
import FilePickerEdges from './FilePickerEdges.vue'
import FilePickerItems from './FilePickerItems.vue'
import FilePickerNameField from './FilePickerNameField.vue'
import FilePickerPanelBar from './FilePickerPanelBar.vue'
import FilePickerSearchField from './FilePickerSearchField.vue'
import FilePickerSearchScope from './FilePickerSearchScope.vue'
import FilePickerTitleRow from './FilePickerTitleRow.vue'
import FilePickerTree from './FilePickerTree.vue'
import { openFilePageAsked, type OpenFileRequest } from './openFilePicker'
import { useFileCommands } from './useFileCommands'
import { useFileMenus } from './useFileMenus'
import { useFileNameField } from './useFileNameField'
import { useFileOpening } from './useFileOpening'
import { usePickerFrame } from './usePickerFrame'
import { usePickerItems } from './usePickerItems'
import { usePickerKeys } from './usePickerKeys'
import { usePlaceSwitch } from './usePlaceSwitch'

/**
 * Windows' open-file dialog, drawn by the app: its rows, its bottom bar and its ways (one file at a time; a click chooses, a double
 * click opens; a folder opens at one click, the reader's wish), over the app's own folder list, which shows only what the app can open.
 * Here it is only put together and given the focus: each job has its own module (README.md).
 */
const props = defineProps<{ request: OpenFileRequest; /** Drawn in its tab, without a window's frame. */ page?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const close = () => emit('close')

// The document viewer comes with it: loaded only once a preview is shown.
const FilePickerPreview = defineAsyncComponent(() => import('./FilePickerPreview.vue'))

const hostWindow = useHostWindow()
/** Drawn in the rail's side panel: narrow, so without the tree, the preview and the name field. */
const inPanel = useIsInNavSidePanel()
const { filePickerLastPath, filePickerTreeOpen, filePickerView, filePickerPreviewOpen, filePickerSearchFolder } = storeToRefs(useSettingsStore())
const tabStore = useTabStore()
const tabId = props.request.pane.activeTabId

// ── What is drawn, and where the focus goes ──────────────────────────────────
const root = ref<HTMLElement | null>(null)
const nameField = ref<InstanceType<typeof FilePickerNameField> | null>(null)
/** The field, or in the side panel the bar that holds it. */
const searchField = ref<{ focus: () => void; openSearch?: () => void; showPath?: () => void } | null>(null)
const addressBar = ref<InstanceType<typeof FilePickerAddressBar> | null>(null)
const list = ref<InstanceType<typeof FilePickerItems> | null>(null)
const isRtl = () => hostWindow.getComputedStyle(root.value!).direction === 'rtl'
function toSearch() {
  if (searchField.value?.openSearch) searchField.value.openSearch()
  else searchField.value?.focus()
}
/** In the side panel the field keeps the focus, as in the catalog: it hands the list's keys on. */
const focusList = () => (inPanel ? searchField.value?.focus() : root.value?.focus({ preventScroll: true }))
/** A field was left: to the list, unless it was left for another field. */
const focusListAfterField = () => void nextTick(() => { if (!hostWindow.document.activeElement?.closest('.open-dialog input')) focusList() })

// ── The parts ────────────────────────────────────────────────────────────────
const items = usePickerItems({
  savedPath: props.request.folder || filePickerLastPath.value,
  onPath: (folder) => {
    filePickerLastPath.value = folder
    if (props.page) tabStore.updateTab(tabId, { explorerPath: folder })
  },
  inPanel,
})
const { kind, sortBy, descending, sort, isQuickPage, folderPath, shown, groups, renaming, query, searching, found, foundSelected, chosen, inFolder } = items
const { path, entries, loading, error, crumbs, canBack, canForward, canUp, history, at, start, open, back, forward, up, goTo } = items.folder
const { selected, active, none: chooseNone } = items.selection
const { results, searching: searchBusy, showLoadingAnimation, indexBuilding, errorMessage } = items.search
const name = useFileNameField({
  items,
  focus: () => { nameField.value?.focus() },
  onEnter: () => { void openChosen() },
  isHeld: () => { return !!problem.value },
})
const { fileName, suggestions, pointed } = name
const opening = useFileOpening({ items, name, request: () => props.request, page: props.page, close, focusList })
const { problem, openFolder, press, pressTwice, openNewTab, openAddress, openChosen } = opening
const commands = useFileCommands({ items, reveal: (index) => list.value?.reveal(index), focusList, focusListAfterField })
const { cut, deleting, reload, rename, endRename, dragItem, dropOn } = commands
const { menu, menuItems, menuMinWidth, organizeMenu, viewMenu, sortMenu, kindMenu, openMenu, itemMenu, folderMenu, treeMenu } = useFileMenus({ items, commands, opening, inPanel })
const { onKeydown, onSearchKeydown } = usePickerKeys({ items, commands, opening, inPanel, list: () => list.value, isRtl, toSearch, editAddress: () => addressBar.value?.edit(), close: props.page ? undefined : close })
const { cardStyle, treeWidth, startDrag } = usePickerFrame(hostWindow, isRtl)
const switchPlace = usePlaceSwitch({ request: () => props.request, page: props.page, inPanel, hostWindow, folder: () => path.value, close })

// ── Coming and going ─────────────────────────────────────────────────────────
const focusedBefore = hostWindow.document.activeElement as HTMLElement | null
let started = false
// The index is woken now, so that the first letter typed in the search finds it ready.
onMounted(() => { void start().finally(() => { started = true }); toSearch(); fileSystemSearchWarmup() })
onBeforeUnmount(() => { if (!props.page && focusedBefore?.isConnected) focusedBefore.focus({ preventScroll: true }) })
watch(openFilePageAsked, (asked) => { if (props.page && asked?.hostWindow === hostWindow && asked.tabId === (inPanel ? undefined : tabId)) toSearch() })
// The side panel's bar opens as the search field, and shows the path from the first folder gone to.
watch(path, () => { if (started) searchField.value?.showPath?.() }, { flush: 'post' })
// A page's folder may be chosen from outside (a home tile) while it is on screen.
watch(() => props.page && props.request.pane.activeTabId === tabId && props.request.pane.activeTab.explorerPath, (folder) => { if (typeof folder === 'string' && folder !== path.value) void open(folder) })
// The dialog is modal: a page under it that takes the focus while it is still loading gives it back.
useEventListener(hostWindow.document, 'focusin', (event: FocusEvent) => {
  if (!props.page && (event.target as Element).closest('.app-shell')) searchField.value?.focus()
})
</script>

<template>
  <Teleport :to="hostWindow.document.body" :disabled="page">
    <!-- The page under it takes no clicks, as under Windows' dialog; it is not dimmed. -->
    <div v-if="!page" class="page-guard app-overlay-area" @contextmenu.prevent />
    <div ref="root" class="open-dialog" :class="{ page, panel: inPanel }" :style="page ? undefined : cardStyle" :role="page ? 'region' : 'dialog'" :aria-modal="page ? undefined : true" :data-modal-dialog="page ? undefined : ''" :aria-label="$t('filePicker.dialog.title')" tabindex="-1" :data-explorer-keys="`${!page || canBack ? 'back' : ''} ${!page || canForward ? 'forward' : ''}`" data-testid="open-file-dialog" @contextmenu.prevent.stop @keydown="onKeydown">
      <FilePickerTitleRow v-if="!page" @grab="startDrag('move', $event)" @switch-place="switchPlace" @close="close" />

      <FilePickerPanelBar v-if="inPanel" ref="searchField" v-model:query="query" :crumbs="crumbs" @open="openFolder" @keys="onSearchKeydown" />
      <div v-else class="address-line">
        <FilePickerAddressBar
          ref="addressBar"
          class="address-bar"
          :path="path"
          :crumbs="crumbs"
          :can-back="canBack"
          :can-forward="canForward"
          :can-up="canUp"
          :history="history"
          :at="at"
          :within="page ? null : root"
          @back="back(); focusList()"
          @forward="forward(); focusList()"
          @go-to="goTo($event); focusList()"
          @up="up(); focusList()"
          @refresh="reload(); focusList()"
          @open="$event ? openAddress($event) : openFolder('')"
          @done="focusListAfterField"
        />
        <FilePickerSearchField ref="searchField" v-model:query="query" @keys="onSearchKeydown" />
      </div>

      <FilePickerCommandLine
        v-model:tree-open="filePickerTreeOpen"
        v-model:preview-open="filePickerPreviewOpen"
        :page="page"
        :in-panel="inPanel"
        :kind="kind"
        :view="filePickerView"
        :can-add-folder="inFolder"
        @organize="organizeMenu"
        @new-folder="commands.newFolder"
        @kind-menu="kindMenu"
        @sort-menu="sortMenu"
        @view-menu="viewMenu"
        @switch-place="switchPlace"
      />

      <div class="body">
        <template v-if="filePickerTreeOpen && !inPanel">
          <div class="tree-pane" :style="{ width: `${treeWidth}px` }"><FilePickerTree :path="path" @open="openFolder" @open-kept="open" @menu="treeMenu" @drop-on="dropOn" /></div>
          <div class="divider" @pointerdown.prevent="startDrag('tree', $event)" />
        </template>
        <div v-if="searching" class="content">
          <FilePickerSearchScope v-if="folderPath" v-model="filePickerSearchFolder" :path="path" :folder-name="crumbs[crumbs.length - 1]?.name" />
          <MessageBanner v-if="errorMessage" class="message" :message="errorMessage" :dismissible="false" />
          <template v-else-if="searchBusy && !results.length">
            <LoadingAnimation v-if="showLoadingAnimation" />
            <p v-if="indexBuilding" class="empty">{{ $t('localFileSearch.pleaseWait') }}</p>
          </template>
          <p v-else-if="!results.length" class="empty">{{ $t('localFileSearch.noResults') }}</p>
          <FilePickerItems
            v-else
            ref="list"
            :items="[]"
            :found="found.list"
            :view="filePickerView"
            :selected="foundSelected"
            :active="found.index"
            :cut="cut"
            :sort-by="found.column"
            :descending="found.descending"
            :renaming="renaming"
            list-key="found"
            :list-number="found.listNumber"
            @press="press"
            @open="pressTwice"
            @new-tab="openNewTab"
            @menu="itemMenu"
            @sort="found.sort"
            @rename="rename"
            @rename-end="endRename"
            @drag-item="dragItem"
          />
        </div>
        <div v-else class="content" @contextmenu.prevent.stop="folderMenu" @click="($event.target as Element).closest('[data-explorer-item], .header') || chooseNone()">
          <MessageBanner v-if="error" class="message" :message="$t(`filePicker.error.${error}`)" :dismissible="false" />
          <LoadingAnimation v-else-if="loading && !entries.length" />
          <p v-else-if="!shown.length" class="empty">{{ $t('filePicker.empty') }}</p>
          <FilePickerItems
            v-else
            ref="list"
            :items="shown"
            :groups="groups"
            :view="filePickerView"
            :selected="selected"
            :active="active"
            :cut="cut"
            :sort-by="sortBy === 'created' || isQuickPage ? null : sortBy"
            :descending="descending"
            :renaming="renaming"
            :list-key="`${path}|${sortBy}|${descending}|${kind}`"
            @press="press"
            @open="pressTwice"
            @new-tab="openNewTab"
            @menu="itemMenu"
            @sort="isQuickPage || sort($event)"
            @rename="rename"
            @rename-end="endRename"
            @drag-item="dragItem"
            @drop-on="dropOn"
          />
        </div>
        <FilePickerPreview v-if="filePickerPreviewOpen && !inPanel" :item="chosen" />
      </div>

      <FilePickerBottomBar v-if="!page" name-id="open-file-name" :kind="kind" @kind-menu="kindMenu" @open="openChosen()" @open-menu="openMenu" @cancel="close" @grab="startDrag('corner', $event)">
        <FilePickerNameField id="open-file-name" ref="nameField" v-model="fileName" :suggestions="suggestions" :pointed="pointed" @typed="name.onTyped" @keys="name.onKeydown" @left="name.closeSuggestions" @recent="name.toggleRecent" @take="name.take" />
      </FilePickerBottomBar>
    </div>
    <FilePickerEdges v-if="!page" :style="cardStyle" @grab="startDrag" />
  </Teleport>
  <ContextMenu ref="menu" :items="menuItems" :within="page ? null : root" :min-width="menuMinWidth" />
  <AlertDialog v-if="problem" :message="problem" @close="problem = ''; nameField?.focus()" />
  <ConfirmDialog
    v-if="deleting"
    :title="$t('filePicker.deleteHidden.title')"
    :desc="$t('filePicker.deleteHidden.text')"
    :confirm-label="$t('filePicker.delete')"
    enter-action="cancel"
    take-focus
    @confirm="commands.confirmDelete"
    @cancel="commands.cancelDelete"
  />
</template>

<style scoped>
.page-guard {
  z-index: 900;
}
.open-dialog {
  position: fixed;
  z-index: 901;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35);
  /* Over the tab strip too, which is the window's caption: here the pointer is the dialog's. */
  app-region: no-drag;
  outline: none;
  font-size: 12px;
  color: var(--text-primary);
}
.open-dialog.page {
  position: relative;
  z-index: auto;
  width: 100%;
  height: 100%;
  border: none;
  border-radius: 0;
  box-shadow: none;
}
.page .address-line {
  padding-top: 3px;
}
.address-line {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding-bottom: 3px;
  padding-inline-end: 6px;
  background: var(--bg-secondary);
}
.address-bar {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding-block: 0;
  background: none;
}
.body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.tree-pane {
  flex-shrink: 0;
  max-width: 45%;
}
.divider {
  position: relative;
  z-index: 2;
  flex-shrink: 0;
  width: 1px;
  background: var(--border-color);
  cursor: col-resize;
}
/* The line is thin and the lists touch it; what the pointer takes hold of is wider, on the side without a scrollbar. */
.divider::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline: 0 -4px;
}
.content {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.message {
  margin: 12px;
}
.empty {
  margin: 24px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
}
</style>
