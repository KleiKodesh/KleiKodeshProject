<script setup lang="ts">
import { ref, computed, h } from 'vue'
import CommentaryPicker from './CommentaryPicker.vue'
import {
  IconChevronDown20Regular,
  IconChevronUp20Regular,
  IconFilter20Regular,
  IconMinimize20Regular,
  IconSearch20Regular,
  IconLink20Regular,
  IconLinkDismiss20Regular,
  IconMoreHorizontal20Regular,
  IconTimeline20Regular,
  IconTimeline20Filled,
} from '@iconify-prerendered/vue-fluent'
import type { CommentarySyncMode } from '../useBookViewScrollSync'
import type { CommentaryGroup } from './useCommentary'
import PaneWindowGlyph from '@/components/PaneWindowGlyph.vue'
import IconListItems from '@/components/IconListItems.vue'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useI18n } from 'vue-i18n'
import { useEventListener } from '@vueuse/core'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'

const { t } = useI18n()

const props = defineProps<{
  groups: CommentaryGroup[]
  /** The active group's index in `groups` (-1: none). */
  activeIndex: number
  scrollToGroupIndex: (index: number) => void
  /** Loads every group's title (the commentator picker lists them all). */
  ensureGroupDetails?: () => Promise<void>
  filterVisible?: boolean
  /** The panel is shown in its own window. */
  detached?: boolean
  /** A detached panel: whether it changes with the line picked in the book. */
  followsBook?: boolean
  /** How the panel follows the book's scroll. */
  syncMode: CommentarySyncMode
  /** The panel shows one commentary as a whole book (not every commentator's words on the line). */
  single?: boolean
}>()

const emit = defineEmits<{
  'toggle-filter': []
  'toggle-search': []
  'toggle-detached': []
  'toggle-follows-book': []
  'toggle-single': []
  close: []
  'set-sync-mode': [mode: CommentarySyncMode]
  /** Previous/next section of the commentator shown in the picker (same as its own header's buttons). */
  'navigate-section': [direction: 'next' | 'prev', bookId: number]
}>()

const filterBtnRef = ref<HTMLElement | null>(null)

defineExpose({ filterBtnRef })

// ── Overflow ──────────────────────────────────────────────────────────────────
// A narrow panel cannot hold every button: they collapse into a "more" menu, worst-first, the way the
// book toolbar's do. The filter button always stays. Widths are a button (24) plus the row's gap (2).
const navEl = ref<HTMLElement | null>(null)
const navWidth = useHostElementSize(navEl).width
const hostWindow = useHostWindow()
/** The room inside the row's padding - read from the element, so it is right from the first frame. */
const contentWidth = computed(() => {
  void navWidth.value
  const el = navEl.value
  if (!el) return 0
  const style = hostWindow.getComputedStyle(el)
  return el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
})
// The three at the left edge (close, pop-out, search) go first, then the rest.
type OverflowKey = 'close' | 'detach' | 'search' | 'follow' | 'sync' | 'single' | 'groups'
const COLLAPSE_ORDER: OverflowKey[] = ['close', 'detach', 'search', 'follow', 'sync', 'single', 'groups']
const ITEM_WIDTH: Record<OverflowKey, number> = { close: 26, detach: 26, search: 26, follow: 26, sync: 26, single: 26, groups: 52 }
// The commentator list keeps up to 160px before any button gives way: its name matters more than them.
// A short name needs less: reserve only its real width, so buttons do not collapse beside empty room.
const LIST_RESERVE = 160
const pickerRef = ref<InstanceType<typeof CommentaryPicker> | null>(null)
const pickerEl = computed(() => (pickerRef.value?.$el as HTMLElement | undefined) ?? null)
const pickerBoxWidth = useHostElementSize(pickerEl).width
/** The picker's natural width, not its flexed box: a squeezed picker must not shrink its own reserve. */
const pickerWidth = computed(() => {
  void pickerBoxWidth.value
  void props.groups[props.activeIndex]
  const el = pickerEl.value
  if (!el) return 0
  // The input shrinks with the wrapper; its text overflows inside it, so add back what it hides.
  const input = el.querySelector<HTMLElement>('.picker-input')
  return el.scrollWidth + (input ? input.scrollWidth - input.clientWidth : 0)
})
const fixedWidth = computed(() => 26 + Math.min(pickerWidth.value || LIST_RESERVE, LIST_RESERVE)) // the filter button, and the commentator list
const MORE_WIDTH = 26 // the more button: only counted once something has to collapse
const collapsedKeys = computed<Set<OverflowKey>>(() => {
  const collapsed = new Set<OverflowKey>()
  const present = COLLAPSE_ORDER.filter((key) => key !== 'follow' || props.detached)
  if (!contentWidth.value) return collapsed
  let used = fixedWidth.value + present.reduce((sum, key) => sum + ITEM_WIDTH[key], 0)
  // Nothing collapses (and no more button shows) until the row really does not fit.
  if (used <= contentWidth.value) return collapsed
  used += MORE_WIDTH
  for (const key of present) {
    if (used <= contentWidth.value) break
    collapsed.add(key)
    used -= ITEM_WIDTH[key]
  }
  return collapsed
})
const hasOverflow = computed(() => collapsedKeys.value.size > 0)
const moreBtnRef = ref<HTMLElement | null>(null)
const moreMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
function openMore() {
  const r = moreBtnRef.value?.getBoundingClientRect()
  if (r) void moreMenu.value?.showAtPosition(r.left, r.bottom + 3, r.right)
}
const DetachGlyph = () => h(PaneWindowGlyph, { kind: props.detached ? 'pop-in' : 'pop-out' })
/** One row per collapsed button, in the row's own order; each does what its button does. */
const moreItems = computed<ContextMenuItem[]>(() => {
  const items: ContextMenuItem[] = []
  const collapsed = collapsedKeys.value
  const group = (list: ContextMenuItem[]) => { if (items.length) items.push({ type: 'separator' }); items.push(...list) }
  if (collapsed.has('groups')) group([
    { icon: IconChevronUp20Regular, label: t('bookView.commentary.prevCommentary'), disabled: !hasPrevious.value, action: () => navigateToGroup(props.activeIndex - 1) },
    { icon: IconChevronDown20Regular, label: t('bookView.commentary.nextCommentary'), disabled: !hasNext.value, action: () => navigateToGroup(props.activeIndex + 1) },
  ])
  if (collapsed.has('single')) group([{ type: 'checkbox', label: t('bookView.commentary.single'), checked: !!props.single, onChange: () => { moreMenu.value?.hide(); emit('toggle-single') } }])
  if (collapsed.has('follow')) group([{ icon: props.followsBook ? IconLink20Regular : IconLinkDismiss20Regular, label: props.followsBook ? t('bookView.commentary.followBookStop') : t('bookView.commentary.followBookStart'), action: () => emit('toggle-follows-book') }])
  if (collapsed.has('sync')) group([{ type: 'submenu', icon: syncIcon.value, label: t('bookView.commentary.sync'), items: syncMenuItems.value }])
  if (collapsed.has('search')) group([{ icon: IconSearch20Regular, label: t('bookView.toolbar.search'), action: () => emit('toggle-search') }])
  if (collapsed.has('detach')) group([{ icon: DetachGlyph, label: props.detached ? t('bookView.commentary.attach') : t('bookView.commentary.detach'), action: () => emit('toggle-detached') }])
  if (collapsed.has('close')) group([{ icon: IconMinimize20Regular, label: t('bookView.commentary.closePanel'), action: () => emit('close') }])
  return items
})
// ── Sync ──────────────────────────────────────────────────────────────────────
// How this panel follows the book's scroll: by line, by TOC section, or not at all.
const SYNC_MODES: CommentarySyncMode[] = ['line', 'section', 'off']
/** The book toolbar's old sync icon: filled while the panel syncs, plain while it does not. */
const syncIcon = computed(() => (props.syncMode === 'off' ? IconTimeline20Regular : IconTimeline20Filled))
const SYNC_LABEL_KEYS: Record<CommentarySyncMode, string> = {
  line: 'bookView.commentary.syncByLine',
  section: 'bookView.commentary.syncBySection',
  off: 'bookView.commentary.syncOff',
}
/** The button's tooltip: what it is, and the mode in force on a second line. The more-menu row shows only the name. */
const syncTitle = computed(() => `${t('bookView.commentary.sync')}\n${t(SYNC_LABEL_KEYS[props.syncMode])}`)
const syncBtnRef = ref<HTMLElement | null>(null)
const syncMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
const syncMenuItems = computed(() => SYNC_MODES.map((mode) => ({
  type: 'checkbox' as const,
  label: t(SYNC_LABEL_KEYS[mode]),
  checked: props.syncMode === mode,
  onChange: () => {
    syncMenu.value?.hide()
    moreMenu.value?.hide()
    if (props.syncMode !== mode) emit('set-sync-mode', mode)
  },
})))
function openSyncMenu() {
  const r = syncBtnRef.value?.getBoundingClientRect()
  if (r) void syncMenu.value?.showAtPosition(r.left, r.bottom + 3, r.right)
}

/** Previous/next by PLACE in the list (a group's labels may not have arrived yet). */
function navigateToGroup(index: number) {
  props.scrollToGroupIndex(index)
}
const hasPrevious = computed(() => props.activeIndex > 0)
const hasNext = computed(
  () => props.activeIndex !== -1 && props.activeIndex < props.groups.length - 1,
)

// ── The same two from the keyboard, while the focus is in this panel ─────────
const shortcuts = useShortcutsStore()
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  // Taken already: Alt+Down in the commentator picker opens its list.
  if (event.defaultPrevented) return
  if (!navEl.value?.closest('[data-commentary-slot]')?.contains(event.target as Node | null)) return
  const action = shortcuts.which(event, ['book.nextCommentary', 'book.previousCommentary'] as const)
  if (!action) return
  event.preventDefault()
  if (action === 'book.nextCommentary') {
    if (hasNext.value) navigateToGroup(props.activeIndex + 1)
  } else if (hasPrevious.value) navigateToGroup(props.activeIndex - 1)
})
/** A button's tooltip: its name, and its keys when it has any. */
function titleWithKeys(label: string, id: string): string {
  const keys = shortcuts.textFor(id)
  return keys ? `${label} (${keys})` : label
}
</script>

<template>
  <!-- Always RTL, even in English UI: it sits over Hebrew text. Right to left: filter,
       previous/next commentator | commentator list | single, sync, follow, search, more, pop-out, close (far left). -->
  <div ref="navEl" class="nav" dir="rtl">
    <button
      ref="filterBtnRef"
      class="btn c-pointer hover-bg"
      :class="{ active: filterVisible }"
      :title="$t('bookView.commentary.filterPanel')"
      @click.stop="emit('toggle-filter')"
    >
      <IconFilter20Regular />
    </button>
    <template v-if="!collapsedKeys.has('groups')">
    <button
      class="btn c-pointer hover-bg"
      :disabled="!hasPrevious"
      :title="titleWithKeys($t('bookView.commentary.prevCommentary'), 'book.previousCommentary')"
      @click="navigateToGroup(activeIndex - 1)"
    >
      <IconChevronUp20Regular />
    </button>
    <button
      class="btn c-pointer hover-bg"
      :disabled="!hasNext"
      :title="titleWithKeys($t('bookView.commentary.nextCommentary'), 'book.nextCommentary')"
      @click="navigateToGroup(activeIndex + 1)"
    >
      <IconChevronDown20Regular />
    </button>
    </template>
    <!-- The commentator picker: shows the current one; type to sort this line's commentators. -->
    <CommentaryPicker ref="pickerRef" class="commentator-picker" :groups="groups" :active-index="activeIndex" :load-names="ensureGroupDetails" :shows-current="single" @pick="navigateToGroup" />
    <!-- One commentary as a whole book, or every commentator on the line. -->
    <button
      v-if="!collapsedKeys.has('single')"
      class="btn c-pointer hover-bg"
      :class="{ active: single }"
      data-testid="commentary-single"
      :title="single ? $t('bookView.commentary.singleOff') : $t('bookView.commentary.singleOn')"
      :aria-pressed="!!single"
      @click.stop="emit('toggle-single')"
    >
      <IconListItems :single="single" />
    </button>
    <button
      v-if="!collapsedKeys.has('sync')"
      ref="syncBtnRef"
      class="btn c-pointer hover-bg"
      :class="{ active: syncMode !== 'off' }"
      data-testid="commentary-sync-mode"
      :title="syncTitle"
      aria-haspopup="menu"
      @click.stop="openSyncMenu"
    >
      <component :is="syncIcon" />
    </button>
    <ContextMenu ref="syncMenu" :items="syncMenuItems" />
    <button
      v-if="detached && !collapsedKeys.has('follow')"
      class="btn c-pointer hover-bg"
      :class="{ active: followsBook }"
      data-testid="commentary-follow-book"
      :title="followsBook ? $t('bookView.commentary.followBookStop') : $t('bookView.commentary.followBookStart')"
      @click.stop="emit('toggle-follows-book')"
    >
      <IconLink20Regular v-if="followsBook" />
      <IconLinkDismiss20Regular v-else />
    </button>
    <!-- Opens the find bar scoped to this panel. -->
    <button
      v-if="!collapsedKeys.has('search')"
      class="btn c-pointer hover-bg"
      data-testid="commentary-search"
      :title="$t('bookView.toolbar.search')"
      @click.stop="emit('toggle-search')"
    >
      <IconSearch20Regular />
    </button>
    <button
      v-if="hasOverflow"
      ref="moreBtnRef"
      class="btn c-pointer hover-bg"
      :title="$t('bookView.toolbar.more')"
      aria-haspopup="menu"
      @click.stop="openMore"
    >
      <IconMoreHorizontal20Regular />
    </button>
    <ContextMenu ref="moreMenu" :items="moreItems" />
    <!-- ORDER (the row is RTL, so the LAST button is the LEFTMOST): the pop-out / pop-in
         and close buttons are always the very last = the far left edge, like a window's own
         buttons (close leftmost). Add new buttons BEFORE them (and before the more button). -->
    <button
      v-if="!collapsedKeys.has('detach')"
      class="btn c-pointer hover-bg"
      data-testid="commentary-toggle-detached"
      :title="detached ? $t('bookView.commentary.attach') : $t('bookView.commentary.detach')"
      @click.stop="emit('toggle-detached')"
    >
      <PaneWindowGlyph :kind="detached ? 'pop-in' : 'pop-out'" />
    </button>
    <button
      v-if="!collapsedKeys.has('close')"
      class="btn c-pointer hover-bg"
      data-testid="commentary-close"
      :title="$t('bookView.commentary.closePanel')"
      @click.stop="emit('close')"
    >
      <IconMinimize20Regular />
    </button>
  </div>
</template>

<style scoped>
.nav {
  display: flex;
  align-items: center;
  gap: 2px;
  width: 100%;
  height: var(--toolbar-horizontal-height);
  overflow: hidden;
  /* --bg-toolbar plus the same bottom rule the book view's top toolbar carries: this strip
     is a row of controls, not reading surface, so it should read as chrome like the
     toolbar does rather than blending into the commentary text below it. The fill also has
     to be opaque either way - the virtual rows scroll underneath it, and the rule is what
     gives them a clean edge to disappear behind. */
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border-color);
  /* Controls at the panel's edges, not inside the text column. */
  position: relative;
  padding-inline: 6px;
}

.btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 4px;
  color: var(--text-primary);
}
.btn svg {
  width: 14px;
  height: 14px;
}
.btn.active {
  color: var(--accent-color);
}
.btn:disabled {
  opacity: 0.3;
  pointer-events: none;
}
.commentator-picker {
  /* As wide as its text (the picker sizes to it); the free room stays after it. */
  flex: 0 1 auto;
  margin-inline-end: auto;
}
</style>
