<script setup lang="ts">
/**
 * A small floating bar of icon buttons above the text selection (a "bubble menu").
 * It offers the SAME items as the place's right-click ContextMenu: the first icon items become
 * buttons, and the trailing "more" button opens that ContextMenu with the full list.
 * Logic: useSelectionToolbar. Look: ContextMenu's tokens (background, border, radius, shadow, hover).
 */
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { IconMoreHorizontal20Regular, IconEyeOff20Regular } from '@iconify-prerendered/vue-fluent'
import { useI18n } from 'vue-i18n'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSelectionToolbar, selectionToolbarButtons, type SelectionToolbarButton } from '@/composables/useSelectionToolbar'
import type ContextMenu from '@/components/ContextMenu.vue'
import type { ContextMenuItem, ContextMenuTextItem, ContextMenuComponentItem } from '@/components/ContextMenu.vue'

const props = defineProps<{
  /** The element whose selections this bar serves. */
  container?: HTMLElement | null
  /** The app-wide fallback: any selection outside the containers that have their own bar. */
  fallback?: boolean
  /** The place's right-click menu items. */
  items: ContextMenuItem[]
  /** The place's right-click menu, opened by "more". */
  menu: InstanceType<typeof ContextMenu> | null
  isBlocked?: () => boolean
  prepare?: () => void
  /** How many menu items become buttons (default 4); the rest stay under "more". */
  maxButtons?: number
}>()

const { t } = useI18n()
const hostWindow = useHostWindow()
const toolbarRef = ref<HTMLElement | null>(null)
/** "Hide in this book": off for this open view only. */
const hiddenHere = ref(false)
const hideChoicesOpen = ref(false)

const toolbar = useSelectionToolbar({
  container: props.fallback ? null : computed(() => props.container ?? null),
  toolbar: toolbarRef,
  isBlocked: () => hiddenHere.value || (props.isBlocked?.() ?? false),
  prepare: () => props.prepare?.(),
})

const buttons = computed(() => selectionToolbarButtons(props.items, props.maxButtons))

// A component row's button opens that same row in a small panel under the bar (one at a time).
const openPanelIndex = ref<number | null>(null)
watch(toolbar.visible, (visible) => {
  if (visible) return
  openPanelIndex.value = null
  hideChoicesOpen.value = false
})

// Unused for a while: the bar fades out and closes. The pointer on it, or an open panel, keeps it.
const IDLE_CLOSE_MS = 4000
const fading = ref(false)
const hovered = ref(false)
let idleTimer: number | undefined

function stopIdleTimer(): void {
  if (idleTimer !== undefined) hostWindow.clearTimeout(idleTimer)
  idleTimer = undefined
  fading.value = false
}

function startIdleTimer(): void {
  stopIdleTimer()
  // Hidden under the pointer: pointerleave never fires, so clear the hover here.
  if (!toolbar.visible.value) hovered.value = false
  if (!toolbar.visible.value || hovered.value || openPanelIndex.value != null || hideChoicesOpen.value) return
  idleTimer = hostWindow.setTimeout(() => {
    idleTimer = undefined
    fading.value = true
  }, IDLE_CLOSE_MS)
}

function onFadeEnd(event: TransitionEvent): void {
  if (fading.value && event.target === event.currentTarget && event.propertyName === 'opacity') {
    fading.value = false
    toolbar.hide()
  }
}

function onPointerEnter(): void {
  hovered.value = true
  stopIdleTimer()
}

function onPointerLeave(): void {
  hovered.value = false
  startIdleTimer()
}

watch([toolbar.visible, toolbar.style, openPanelIndex, hideChoicesOpen], startIdleTimer)
onBeforeUnmount(stopIdleTimer)

function buttonLabel(item: SelectionToolbarButton): string {
  return item.type === 'component' ? item.toolbar.label : item.label
}

function buttonIcon(item: SelectionToolbarButton) {
  return item.type === 'component' ? item.toolbar.icon : item.icon
}

function press(item: SelectionToolbarButton, index: number): void {
  if (item.type === 'component') {
    toolbar.restoreSelection()
    if (item.toolbar.action) {
      item.toolbar.action()
      toolbar.hide()
      return
    }
    hideChoicesOpen.value = false
    openPanelIndex.value = openPanelIndex.value === index ? null : index
    return
  }
  run(item)
}

function closePanel(): void {
  openPanelIndex.value = null
  toolbar.hide()
}

const openPanelItem = computed(() => {
  const item = openPanelIndex.value == null ? null : buttons.value[openPanelIndex.value]
  return item?.type === 'component' ? (item as ContextMenuComponentItem) : null
})

function tooltip(item: ContextMenuTextItem): string {
  return item.shortcut ? `${item.label} (${item.shortcut})` : item.label
}

function run(item: ContextMenuTextItem): void {
  toolbar.restoreSelection()
  item.action()
  toolbar.hide()
}

function openMore(event: MouseEvent): void {
  const button = event.currentTarget as HTMLElement
  const rect = button.getBoundingClientRect()
  toolbar.restoreSelection()
  toolbar.hide()
  void props.menu?.showAtPosition(rect.left, rect.bottom + 2)
}

/** Like Edge's crossed-out eye: hide always (Settings brings it back) or only in this book. */
function toggleHideChoices(): void {
  openPanelIndex.value = null
  hideChoicesOpen.value = !hideChoicesOpen.value
}

function hideAlways(): void {
  useSettingsStore().selectionToolbarEnabled = false
  toolbar.hide()
}

function hideInThisBook(): void {
  hiddenHere.value = true
  toolbar.hide()
}

defineExpose({ hide: toolbar.hide })
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div
      v-if="toolbar.visible.value && (buttons.length > 0 || menu)"
      ref="toolbarRef"
      class="selection-toolbar"
      :class="{ fading }"
      role="toolbar"
      :aria-label="t('components.selectionToolbar.label')"
      :style="toolbar.style.value"
      @pointerenter="onPointerEnter"
      @pointerleave="onPointerLeave"
      @transitionend="onFadeEnd"
      @mousedown.prevent
      @click.stop
    >
      <button
        v-for="(item, index) in buttons"
        :key="index"
        type="button"
        class="selection-toolbar-button"
        :class="{ open: openPanelIndex === index }"
        :title="item.type === 'component' ? buttonLabel(item) : tooltip(item)"
        :aria-label="buttonLabel(item)"
        @click="press(item, index)"
      >
        <component :is="buttonIcon(item)" />
      </button>
      <button
        v-if="menu"
        type="button"
        class="selection-toolbar-button"
        :title="t('components.selectionToolbar.more')"
        :aria-label="t('components.selectionToolbar.more')"
        @click="openMore"
      >
        <IconMoreHorizontal20Regular />
      </button>
      <button
        type="button"
        class="selection-toolbar-button"
        :class="{ open: hideChoicesOpen }"
        :title="t('components.selectionToolbar.hide')"
        :aria-label="t('components.selectionToolbar.hide')"
        :aria-expanded="hideChoicesOpen"
        @click="toggleHideChoices"
      >
        <IconEyeOff20Regular />
      </button>
      <div v-if="hideChoicesOpen" class="selection-toolbar-panel selection-toolbar-hide-choices" role="menu">
        <button v-if="!fallback" type="button" role="menuitem" class="selection-toolbar-choice" @click="hideInThisBook">
          {{ t('components.selectionToolbar.hideInThisBook') }}
        </button>
        <button type="button" role="menuitem" class="selection-toolbar-choice" @click="hideAlways">
          {{ t('components.selectionToolbar.hideAlways') }}
        </button>
      </div>
      <div v-if="openPanelItem" class="selection-toolbar-panel">
        <component :is="openPanelItem.component" v-bind="openPanelItem.props ?? {}" @close="closePanel" />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* ContextMenu's chrome: same background, border and radius; slim and quiet. */
.selection-toolbar {
  position: fixed;
  z-index: 9998;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 2px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.1);
  user-select: none;
  /* Quiet until the pointer comes near. */
  opacity: 0.7;
  transition: opacity 0.12s;
}
.selection-toolbar:hover,
.selection-toolbar:focus-within {
  opacity: 1;
}
/* Idle close: a slow fade, then the bar hides (transitionend). */
.selection-toolbar.fading {
  opacity: 0;
  transition: opacity 0.6s;
}
.selection-toolbar-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
}
.selection-toolbar-button svg {
  width: 14px;
  height: 14px;
}
/* ContextMenu's row hover/press tints. */
.selection-toolbar-button:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.selection-toolbar-button.open {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
/* A component row opened from its button: ContextMenu's chrome and row metrics, under the bar. */
.selection-toolbar-panel {
  --context-menu-row-height: 27px;
  --context-menu-row-padding-block: 2px;
  --context-menu-row-padding-inline: 10px;
  position: absolute;
  top: 0;
  inset-inline-start: calc(100% + 4px);
  white-space: nowrap;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  box-shadow:
    0 2px 8px rgba(0, 0, 0, 0.12),
    0 8px 24px rgba(0, 0, 0, 0.08);
}
.selection-toolbar-hide-choices {
  display: flex;
  flex-direction: column;
  padding: 2px;
}
/* ContextMenu's text row. */
.selection-toolbar-choice {
  height: 27px;
  padding: 0 10px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  text-align: start;
  cursor: pointer;
}
.selection-toolbar-choice:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.selection-toolbar-button:active {
  background: color-mix(in srgb, var(--text-primary) 13%, transparent);
}
</style>
