<script setup lang="ts">
import { ref, computed, h, onMounted, nextTick } from 'vue'
import { normalize } from '@/utils/normalizeText'
import {
  IconChevronDown20Regular,
  IconChevronUp20Regular,
  IconChevronRight20Regular,
  IconChevronLeft20Regular,
  IconBookOpen20Regular,
  IconFilter20Regular,
  IconLink20Regular,
  IconLinkDismiss20Regular,
  IconMoreHorizontal20Regular,
  IconTimeline20Regular,
  IconTimeline20Filled,
  IconTextBulletListTree20Regular,
} from '@iconify-prerendered/vue-fluent'
import type { CommentarySyncMode } from '../useBookViewScrollSync'
import type { CommentaryGroup } from './useCommentary'
import PaneWindowGlyph from '@/components/PaneWindowGlyph.vue'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useBookFont } from '../useBookFont'
import type { PinnedCommentaryGroup } from '../bookViewTypes'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = defineProps<{
  groups: CommentaryGroup[]
  scrollToGroup: (bookId: number, sectionLabel?: string, subSectionLabel?: string, reason?: string) => void
  activePinnedGroup: PinnedCommentaryGroup | null
  filterVisible?: boolean
  /** The panel's TOC tree is open. */
  tocVisible?: boolean
  /** The book has a TOC (the TOC button shows only then). */
  hasToc?: boolean
  activeTocPath?: string
  /** The panel is shown in its own window. */
  detached?: boolean
  /** A detached panel: whether it changes with the line picked in the book. */
  followsBook?: boolean
  /** How the panel follows the book's scroll. */
  syncMode: CommentarySyncMode
}>()

const emit = defineEmits<{
  'navigate-section': [direction: 'next' | 'prev', bookId: number]
  'toggle-filter': []
  'toggle-toc': []
  'toggle-search': []
  'open-book': [bookId: number, lineIndex: number]
  'toggle-detached': []
  'toggle-follows-book': []
  'set-sync-mode': [mode: CommentarySyncMode]
}>()

const filterBtnRef = ref<HTMLElement | null>(null)
const tocBtnRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)

defineExpose({ filterBtnRef, tocBtnRef })

// ── Overflow ──────────────────────────────────────────────────────────────────
// A narrow panel cannot hold every button: they collapse into a "more" menu, worst-first, the way the
// book toolbar's do. The filter button and the search box (kept at least MIN_SEARCH wide) always stay. Widths are a button (24) plus the row's gap (2), a separator-and-gap for the pairs.
const navEl = ref<HTMLElement | null>(null)
const navWidth = useHostElementSize(navEl).width
const hostWindow = useHostWindow()
const bookFont = useBookFont()
/** The room inside the row's padding - read from the element, so it is right from the first frame. */
const contentWidth = computed(() => {
  void navWidth.value
  void bookFont.values.value.linesContentMaxWidth // the book's column width, which the row's side padding follows
  const el = navEl.value
  if (!el) return 0
  const style = hostWindow.getComputedStyle(el)
  return el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
})
type OverflowKey = 'detach' | 'follow' | 'sync' | 'toc' | 'open-book' | 'sections' | 'groups'
const COLLAPSE_ORDER: OverflowKey[] = ['detach', 'follow', 'sync', 'toc', 'open-book', 'sections', 'groups']
const ITEM_WIDTH: Record<OverflowKey, number> = { detach: 26, follow: 26, sync: 26, toc: 26, 'open-book': 26, sections: 52 + 20, groups: 52 + 20 }
const MIN_SEARCH = 70
const FIXED_WIDTH = 26 + 20 // the filter button, its separator and gaps
const MORE_WIDTH = 26 // the more button: only counted once something has to collapse
const collapsedKeys = computed<Set<OverflowKey>>(() => {
  const collapsed = new Set<OverflowKey>()
  const present = COLLAPSE_ORDER.filter((key) => (key !== 'follow' || props.detached) && (key !== 'toc' || props.hasToc))
  if (!contentWidth.value) return collapsed
  let used = FIXED_WIDTH + MIN_SEARCH + present.reduce((sum, key) => sum + ITEM_WIDTH[key], 0)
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
    { icon: IconChevronUp20Regular, label: t('bookView.commentary.prevCommentary'), disabled: !hasPrevious.value, action: () => navigateToGroup(props.groups[activeIndex.value - 1]!) },
    { icon: IconChevronDown20Regular, label: t('bookView.commentary.nextCommentary'), disabled: !hasNext.value, action: () => navigateToGroup(props.groups[activeIndex.value + 1]!) },
  ])
  if (collapsed.has('sections')) group([
    { icon: IconChevronRight20Regular, label: t('bookView.commentary.prevSection'), disabled: !props.activePinnedGroup, action: () => props.activePinnedGroup && emit('navigate-section', 'prev', props.activePinnedGroup.bookId) },
    { icon: IconChevronLeft20Regular, label: t('bookView.commentary.nextSection'), disabled: !props.activePinnedGroup, action: () => props.activePinnedGroup && emit('navigate-section', 'next', props.activePinnedGroup.bookId) },
  ])
  if (collapsed.has('toc')) group([{ type: 'checkbox', icon: IconTextBulletListTree20Regular, label: t('bookView.commentary.toc'), checked: !!props.tocVisible, onChange: () => { moreMenu.value?.hide(); emit('toggle-toc') } }])
  if (collapsed.has('open-book')) group([{ icon: IconBookOpen20Regular, label: openBookTooltip.value, action: openActiveBook }])
  if (collapsed.has('follow')) group([{ icon: props.followsBook ? IconLink20Regular : IconLinkDismiss20Regular, label: props.followsBook ? t('bookView.commentary.followBookStop') : t('bookView.commentary.followBookStart'), action: () => emit('toggle-follows-book') }])
  if (collapsed.has('sync')) group([{ type: 'submenu', icon: syncIcon.value, label: t('bookView.commentary.sync'), items: syncMenuItems.value }])
  if (collapsed.has('detach')) group([{ icon: DetachGlyph, label: props.detached ? t('bookView.commentary.attach') : t('bookView.commentary.detach'), action: () => emit('toggle-detached') }])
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

const componentId = Math.random().toString(36).slice(2)

onMounted(() => nextTick(() => inputRef.value?.focus()))

const groupLabel = (g: CommentaryGroup) => g.path

function navigateToGroup(g: CommentaryGroup) {
  props.scrollToGroup(g.bookId, g.sectionLabel, g.subSectionLabel, 'header-nav-picker')
  if (inputRef.value) inputRef.value.value = ''
}

const activeGroup = computed(() =>
  props.activePinnedGroup
    ? props.groups.find(
        (g) =>
          g.bookId === props.activePinnedGroup!.bookId &&
          (g.sectionLabel ?? '') === props.activePinnedGroup!.sectionLabel &&
          (g.subSectionLabel ?? '') === props.activePinnedGroup!.subSectionLabel,
      ) ?? null
    : null,
)

// The commentator's title, also while its list is still loading (no group yet): the pin
// keeps the title of the group it was made from. Without this the box showed its search
// placeholder for a moment on every line change.
const activeBookTitle = computed(() =>
  activeGroup.value?.bookTitle
    ?? props.activePinnedGroup?.bookTitle
    ?? '',
)

const openBookTooltip = computed(() => {
  const bookTitle = activeBookTitle.value
  const full = props.activeTocPath ? `${bookTitle} ${props.activeTocPath}` : bookTitle
  return full ? t('bookView.commentary.openInNewTabNamed', { name: full }) : t('bookView.commentary.openInNewTab')
})

const activeFullLabel = computed(() => {
  const bookTitle = activeBookTitle.value
  return props.activeTocPath ? `${bookTitle} ${props.activeTocPath}` : bookTitle
})

const activeIndex = computed(() => {
  if (!props.activePinnedGroup) return -1
  return props.groups.findIndex(
    (g) =>
      g.bookId === props.activePinnedGroup!.bookId &&
      (g.sectionLabel ?? '') === props.activePinnedGroup!.sectionLabel &&
      (g.subSectionLabel ?? '') === props.activePinnedGroup!.subSectionLabel,
  )
})
const hasPrevious = computed(() => activeIndex.value > 0)
const hasNext = computed(
  () => activeIndex.value !== -1 && activeIndex.value < props.groups.length - 1,
)

function openActiveBook() {
  const group = activeGroup.value
  if (group?.lines[0] != null) emit('open-book', group.bookId, group.lines[0].lineIndex)
}

// Set to true only when the user types — guards handleSelect against spurious
// 'change' events fired by datalist re-renders during virtualizer scrolls.
const userHasTyped = ref(false)

function onInput() {
  userHasTyped.value = true
}

function handleSelect() {
  // Only navigate if the user actually typed something — spurious 'change' events
  // fire when the datalist re-renders (e.g. during virtualizer scroll). Those events
  // have no preceding 'input' event so userHasTyped stays false.
  if (!userHasTyped.value) return
  userHasTyped.value = false
  const val = normalize(inputRef.value?.value ?? '')
  const match = props.groups.find(
    (g) => normalize(groupLabel(g)) === val || normalize(g.bookTitle) === val,
  )
  if (match) navigateToGroup(match)
}

function handleKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') {
    // Let the event bubble up to the commentary scroller's useScopedKeys handler
    // which will emit toggle-search correctly.
    return
  }
  if (e.key !== 'Enter') return
  const val = normalize((inputRef.value?.value ?? '').trim())
  if (!val) return
  const matches = props.groups.filter(
    (g) => normalize(groupLabel(g)).includes(val) || normalize(g.bookTitle).includes(val),
  )
  if (matches.length === 1) navigateToGroup(matches[0]!)
}
</script>

<template>
  <!-- Always RTL, even in English UI: it sits over Hebrew text. -->
  <div ref="navEl" class="nav" dir="rtl">
    <button
      ref="filterBtnRef"
      class="btn c-pointer hover-bg"
      :class="{ active: filterVisible }"
      :title="$t('bookView.commentary.tree')"
      @click.stop="emit('toggle-filter')"
    >
      <IconFilter20Regular />
    </button>
    <div class="sep" />
    <div class="search-wrapper" :title="activeFullLabel || undefined">
      <IconChevronDown20Regular class="search-icon" />
      <input
        ref="inputRef"
        type="text"
        class="search-input"
        :list="`commentary-list-${componentId}`"
        :placeholder="activeFullLabel || $t('bookView.commentary.searchPlaceholder')"
        @input="onInput"
        @change="handleSelect"
        @keydown="handleKeydown"
      />
      <datalist :id="`commentary-list-${componentId}`">
        <option v-for="g in groups" :key="`${g.bookId}::${g.sectionLabel ?? ''}::${g.subSectionLabel ?? ''}`" :value="groupLabel(g)" />
      </datalist>
    </div>
    <template v-if="!collapsedKeys.has('groups')">
    <button
      class="btn c-pointer hover-bg"
      :disabled="!hasPrevious"
      :title="$t('bookView.commentary.prevCommentary')"
      @click="navigateToGroup(groups[activeIndex - 1]!)"
    >
      <IconChevronUp20Regular />
    </button>
    <button
      class="btn c-pointer hover-bg"
      :disabled="!hasNext"
      :title="$t('bookView.commentary.nextCommentary')"
      @click="navigateToGroup(groups[activeIndex + 1]!)"
    >
      <IconChevronDown20Regular />
    </button>
    <div class="sep" />
    </template>
    <template v-if="!collapsedKeys.has('sections')">
    <button
      class="btn c-pointer hover-bg"
      :title="$t('bookView.commentary.prevSection')"
      :disabled="!activePinnedGroup"
      @click="activePinnedGroup && emit('navigate-section', 'prev', activePinnedGroup.bookId)"
    >
      <IconChevronRight20Regular class="dir-icon" />
    </button>
    <button
      class="btn c-pointer hover-bg"
      :title="$t('bookView.commentary.nextSection')"
      :disabled="!activePinnedGroup"
      @click="activePinnedGroup && emit('navigate-section', 'next', activePinnedGroup.bookId)"
    >
      <IconChevronLeft20Regular class="dir-icon" />
    </button>
    <div class="sep" />
    </template>
    <button
      v-if="hasToc && !collapsedKeys.has('toc')"
      ref="tocBtnRef"
      class="btn c-pointer hover-bg"
      :class="{ active: tocVisible }"
      data-testid="commentary-toc"
      :title="$t('bookView.commentary.toc')"
      @click.stop="emit('toggle-toc')"
    >
      <IconTextBulletListTree20Regular />
    </button>
    <button
      v-if="!collapsedKeys.has('open-book')"
      class="btn c-pointer hover-bg"
      :title="openBookTooltip"
      @click.stop="openActiveBook()"
    >
      <IconBookOpen20Regular />
    </button>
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
      v-if="!collapsedKeys.has('detach')"
      class="btn c-pointer hover-bg"
      data-testid="commentary-toggle-detached"
      :title="detached ? $t('bookView.commentary.attach') : $t('bookView.commentary.detach')"
      @click.stop="emit('toggle-detached')"
    >
      <PaneWindowGlyph :kind="detached ? 'pop-in' : 'pop-out'" />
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
  /* Strip stays full width; its controls sit inside the same centred column as the
     commentary lines (--lines-content-max-width), so the edges line up with the text. */
  --nav-col-inset: calc((100% - var(--lines-content-max-width, 100%)) / 2 + var(--commentary-pad-inline, 12px) - 6px);
  position: relative;
  padding-inline: max(6px, var(--nav-col-inset));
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
.sep {
  width: 1px;
  height: 14px;
  flex-shrink: 0;
  /* --border-color, like every other static separator in the app. This one used a
     hand-mixed --text-secondary at 20% and read a shade off from its neighbours. */
  background: var(--border-color);
  margin-inline: 2px;
}
.search-wrapper {
  flex: 1;
  min-width: 0;
  position: relative;
  display: flex;
  align-items: center;
}
.search-icon {
  position: absolute;
  inset-inline-end: 4px;
  width: 12px;
  height: 12px;
  color: var(--text-secondary);
  pointer-events: none;
}
.search-input {
  width: 100%;
  height: 20px;
  box-sizing: border-box;
  padding-inline: 6px 18px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: color-mix(in srgb, var(--hover-bg) 55%, transparent);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 11px;
  outline: none;
  appearance: none;
  -webkit-appearance: none;
}
.search-input::placeholder {
  color: var(--text-secondary);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.search-input::-webkit-calendar-picker-indicator,
.search-input::-webkit-list-button {
  display: none;
  opacity: 0;
  pointer-events: none;
}
</style>
