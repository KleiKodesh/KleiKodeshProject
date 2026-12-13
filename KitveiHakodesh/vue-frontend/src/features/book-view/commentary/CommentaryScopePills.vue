<script setup lang="ts">
/**
 * The commentary filter's rows at the top, everything picked by default; each opens a menu:
 * - categories: a two-level tree - the sections, each expandable to its subsections - with
 *   tri-state checks and "select all". The check on the row itself toggles every category;
 *   a group row's check toggles all its books.
 *   What is picked limits the book list and the panel's commentaries
 *   (uncheckedCommentaryBooks: hidden).
 * - one row per custom group (books saved from a + search): its menu checks or unchecks the
 *   group's books, all at once or one by one.
 * Beside the rows: the + that starts a new group, and per group an ✕ that deletes it (shown
 * while its row is hovered).
 */
import { computed, nextTick, ref, watch } from 'vue'
import { IconAdd16Regular, IconChevronDown12Regular, IconDismiss16Regular } from '@iconify-prerendered/vue-fluent'
import { useI18n } from 'vue-i18n'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useHostBoundingUpdates, useHostResizeObserver } from '@/composables/useHostResizeObserver'
import { displayCommentaryLabel } from './commentaryLabelDisplay'

export interface CommentaryScopeSection {
  label: string
  subsections: string[]
}

type CheckState = 'checked' | 'mixed' | 'unchecked'

interface MenuRow {
  key: string
  label: string
  state: CheckState
  /** Pick (true) or unpick this row. */
  set: (picked: boolean) => void
  /** Tree level in the categories menu: 0 = category, 1 = its subcategory. */
  depth?: number
  /** A category with subcategories: whether they are shown under it. */
  expanded?: boolean | null
}

/** A custom group's pill: its name, and its books with their check state. */
export interface CommentaryGroupPill {
  name: string
  books: { bookId: number; label: string; checked: boolean }[]
}

const props = defineProps<{
  sections: CommentaryScopeSection[]
  /** Unpicked keys (uncheckedCommentaryBooks ScopeCheckState.hidden). */
  hidden: ReadonlySet<string>
  groups: CommentaryGroupPill[]
}>()

const emit = defineEmits<{
  set: [sectionLabel: string, subSectionLabel: string | null, picked: boolean]
  /** Check (true) or uncheck the given books of a custom group. */
  'set-group-books': [groupIndex: number, bookIds: number[], checked: boolean]
  'delete-group': [groupIndex: number]
  /** The + button: open the search that makes a new group. */
  add: []
}>()

const hostWindow = useHostWindow()
const { t } = useI18n()

// ── States ──────────────────────────────────────────────────────────────────
function isSubPicked(section: string, sub: string): boolean {
  const key = `${section}::${sub}`
  return props.hidden.has(section) ? props.hidden.has(`+${key}`) : !props.hidden.has(key)
}
function sectionState(section: CommentaryScopeSection): CheckState {
  const prefix = `${section.label}::`
  if (!props.hidden.has(section.label)) {
    return [...props.hidden].some((k) => k.startsWith(prefix)) ? 'mixed' : 'checked'
  }
  return [...props.hidden].some((k) => k.startsWith(`+${prefix}`)) ? 'mixed' : 'unchecked'
}
function overall(states: CheckState[]): CheckState {
  if (!states.length || states.every((s) => s === 'checked')) return 'checked'
  if (states.every((s) => s === 'unchecked')) return 'unchecked'
  return 'mixed'
}

/** The categories menu: a two-level tree - each category, and under it (when expanded) its subcategories. */
const expandedCategories = ref(new Set<string>())
function toggleExpanded(label: string) {
  const next = new Set(expandedCategories.value)
  if (next.has(label)) next.delete(label)
  else next.add(label)
  expandedCategories.value = next
}
const categoryTopRows = computed<MenuRow[]>(() =>
  props.sections.map((section) => ({
    key: section.label,
    label: displayCommentaryLabel(section.label),
    state: sectionState(section),
    set: (picked: boolean) => emit('set', section.label, null, picked),
    depth: 0,
    expanded: section.subsections.length ? expandedCategories.value.has(section.label) : null,
  })),
)
const categoryTreeRows = computed<MenuRow[]>(() =>
  props.sections.flatMap((section, index) => {
    const top = categoryTopRows.value[index]!
    if (!top.expanded) return [top]
    return [
      top,
      ...section.subsections.map((sub) => ({
        key: `${section.label}::${sub}`,
        label: displayCommentaryLabel(sub),
        state: (isSubPicked(section.label, sub) ? 'checked' : 'unchecked') as CheckState,
        set: (picked: boolean) => emit('set', section.label, sub, picked),
        depth: 1,
        expanded: null,
      })),
    ]
  }),
)
const categoriesState = computed(() => overall(categoryTopRows.value.map((r) => r.state)))
/** The check on the categories row: all picked -> unpick every category; otherwise pick every one. */
function toggleAllCategories() {
  setAll(categoryTopRows.value, categoriesState.value)
}
/** The check on a custom group's row: all its books checked -> uncheck them all; otherwise check them all. */
function toggleGroup(index: number) {
  const rows = groupRows(index)
  const pick = overall(rows.map((r) => r.state)) !== 'checked'
  const ids = rows.filter((row) => (row.state === 'checked') !== pick).map((row) => Number(row.key))
  if (ids.length) emit('set-group-books', index, ids, pick)
}

function groupRows(index: number): MenuRow[] {
  const group = props.groups[index]
  if (!group) return []
  return group.books.map((book) => ({
    key: String(book.bookId),
    label: book.label,
    state: (book.checked ? 'checked' : 'unchecked') as CheckState,
    set: (picked: boolean) => emit('set-group-books', index, [book.bookId], picked),
  }))
}
function groupState(index: number): CheckState {
  return overall(groupRows(index).map((r) => r.state))
}

/** "Select all": all picked -> unpick every row; otherwise pick every row. A group's books go in one write. */
function setAll(rows: MenuRow[], state: CheckState) {
  const pick = state !== 'checked'
  const menu = openMenu.value
  if (menu?.startsWith('group:')) {
    const index = Number(menu.slice(6))
    const ids = rows.filter((row) => row.state !== (pick ? 'checked' : 'unchecked')).map((row) => Number(row.key))
    if (ids.length) emit('set-group-books', index, ids, pick)
    return
  }
  for (const row of rows) if (row.state !== (pick ? 'checked' : 'unchecked')) row.set(pick)
}
function deleteGroup(index: number) {
  if (openMenu.value?.startsWith('group:')) openMenu.value = null
  emit('delete-group', index)
}

// ── Menus (one open at a time), teleported and attached to their pill ─────────
/** 'categories', or `group:<index>`. */
type MenuId = string
const openMenu = ref<MenuId | null>(null)
const pillEls = new Map<MenuId, HTMLElement>()
const anchorEl = ref<HTMLElement | null>(null)
const menuRef = ref<HTMLElement | null>(null)
const menuRows = computed(() => {
  const menu = openMenu.value
  if (menu === 'categories') return categoryTreeRows.value
  return menu?.startsWith('group:') ? groupRows(Number(menu.slice(6))) : []
})
// "Select all" is over the top level only (a category covers its subcategories).
const menuTopRows = computed(() => menuRows.value.filter((r) => !r.depth))
const menuAllState = computed(() => overall(menuTopRows.value.map((r) => r.state)))
// A group menu whose group is gone (deleted, or a restore replaced the list): it closes.
watch(() => props.groups.length, (count) => {
  const menu = openMenu.value
  if (menu?.startsWith('group:') && Number(menu.slice(6)) >= count) openMenu.value = null
})

// Where the menu goes, in the host window's viewport: its right edge on the pill's right edge,
// pushed back inside the window (8px margin) when it would spill past either side, and no
// taller than the room under the pill (it scrolls only when the window is too short).
// Re-measured on open and whenever the pill, the menu or the window moves or resizes.
const VIEWPORT_MARGIN = 8
const menuPlace = ref({ top: 0, left: 0, maxHeight: 0 })
function place() {
  const pill = anchorEl.value
  if (!pill || !openMenu.value) return
  const rect = pill.getBoundingClientRect()
  const menuWidth = menuRef.value?.offsetWidth ?? 0
  const viewportWidth = hostWindow.document.documentElement.clientWidth
  const viewportHeight = hostWindow.document.documentElement.clientHeight
  const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.right - menuWidth, viewportWidth - VIEWPORT_MARGIN - menuWidth))
  const top = rect.bottom + 4
  menuPlace.value = { top, left, maxHeight: Math.max(80, viewportHeight - VIEWPORT_MARGIN - top) }
}
useHostBoundingUpdates(anchorEl, place)
useHostResizeObserver(menuRef, place)
watch(openMenu, () => nextTick(place))
const menuStyle = computed(() => ({
  top: `${menuPlace.value.top}px`,
  left: `${menuPlace.value.left}px`,
  maxHeight: `${menuPlace.value.maxHeight}px`,
}))

useDropdownClose(menuRef, () => (openMenu.value = null), {
  toggleButton: anchorEl,
  // Placed above, inside the window; the generic fit's translate would go stale as it moves.
  fitToViewport: false,
})

// A click on the other pill while a menu is open closed it (outside click) and opens this one.
function onPill(menu: MenuId) {
  if (openMenu.value === menu) {
    openMenu.value = null
    return
  }
  anchorEl.value = pillEls.get(menu) ?? null
  openMenu.value = menu
}
function setPillEl(menu: MenuId, el: unknown) {
  if (el instanceof HTMLElement) pillEls.set(menu, el)
  else pillEls.delete(menu)
}

/** The rows at the top: categories, then one per custom group. */
const filterEntries = computed(() => [
  { id: 'categories', label: t('bookView.commentary.categories'), state: categoriesState.value, disabled: false, groupIndex: -1 },
  ...props.groups.map((group, index) => ({ id: `group:${index}`, label: group.name, state: groupState(index), disabled: false, groupIndex: index })),
])
</script>

<template>
  <div class="scope-pills" role="group">
    <!-- Two columns: each filter row, and on its line the side button - + by the categories,
         an ✕ (on hover) by each custom group. A row's check toggles all it holds. -->
    <template v-for="entry in filterEntries" :key="entry.id">
      <div :ref="(el) => setPillEl(entry.id, el)" class="filter-row" :class="{ open: openMenu === entry.id }">
        <button
          type="button"
          class="filter-row-check toggle"
          role="checkbox"
          :aria-checked="entry.state === 'mixed' ? 'mixed' : entry.state === 'checked'"
          :title="$t('bookView.selectAll')"
          @mousedown.prevent
          @click="entry.groupIndex < 0 ? toggleAllCategories() : toggleGroup(entry.groupIndex)"
        >{{ entry.state === 'checked' ? '\u2713' : entry.state === 'mixed' ? '\u2013' : '' }}</button>
        <button
          type="button"
          class="filter-row-open"
          aria-haspopup="menu"
          :aria-expanded="openMenu === entry.id"
          @mousedown.prevent
          @click="onPill(entry.id)"
        >
          <span class="filter-row-label">{{ entry.label }}</span>
          <IconChevronDown12Regular class="filter-row-chevron" />
        </button>
      </div>
      <button
        v-if="entry.id === 'categories'"
        type="button"
        class="side-btn c-pointer hover-bg"
        :title="$t('bookView.commentary.addGroup')"
        :aria-label="$t('bookView.commentary.addGroup')"
        @mousedown.prevent
        @click="emit('add')"
      >
        <IconAdd16Regular />
      </button>
      <button
        v-else
        type="button"
        class="side-btn on-hover c-pointer hover-bg"
        :title="$t('bookView.commentary.deleteGroup')"
        :aria-label="$t('bookView.commentary.deleteGroup')"
        @mousedown.prevent
        @click="deleteGroup(entry.groupIndex)"
      >
        <IconDismiss16Regular />
      </button>
    </template>

    <Teleport :to="hostWindow.document.body">
      <div
        v-if="openMenu"
        ref="menuRef"
        class="commentary-scope-menu"
        dir="rtl"
        role="menu"
        :style="menuStyle"
      >
        <button
          class="scope-menu-row whole"
          role="menuitemcheckbox"
          :aria-checked="menuAllState === 'mixed' ? 'mixed' : menuAllState === 'checked'"
          @mousedown.prevent
          @click="setAll(menuTopRows, menuAllState)"
        >
          <span class="scope-menu-check" aria-hidden="true">{{ menuAllState === 'checked' ? '\u2713' : menuAllState === 'mixed' ? '\u2013' : '' }}</span>
          <span class="scope-menu-label">{{ $t('bookView.selectAll') }}</span>
        </button>
        <div
          v-for="row in menuRows"
          :key="row.key"
          class="scope-menu-row"
          :class="{ sub: row.depth === 1 }"
        >
          <button
            class="scope-menu-pick"
            role="menuitemcheckbox"
            :aria-checked="row.state === 'mixed' ? 'mixed' : row.state === 'checked'"
            :title="row.label"
            @mousedown.prevent
            @click="row.set(row.state !== 'checked')"
          >
            <span class="scope-menu-check" aria-hidden="true">{{ row.state === 'checked' ? '\u2713' : row.state === 'mixed' ? '\u2013' : '' }}</span>
            <span class="scope-menu-label">{{ row.label }}</span>
          </button>
          <!-- A category with subcategories: the arrow shows or hides them (the tree's second level). -->
          <button
            v-if="row.expanded != null"
            class="scope-menu-expander"
            :class="{ open: row.expanded }"
            :aria-expanded="row.expanded"
            :aria-label="row.label"
            @mousedown.prevent
            @click="toggleExpanded(row.key)"
          >
            <IconChevronDown12Regular />
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.scope-pills {
  /* Filter rows in the first column, their side buttons in the second. A name stays on one line,
     never cut: the panel grows to the longest row. */
  display: grid;
  grid-template-columns: minmax(max-content, 1fr) auto;
  align-items: center;
  column-gap: 4px;
  padding: 2px 0 4px;
  padding-inline-end: 6px;
  border-bottom: 1px solid var(--border-color);
  /* Slightly darker than the list under it, so the filter block reads as its own section. */
  background: color-mix(in srgb, var(--text-primary) 1%, var(--tree-bg, var(--bg-secondary)));
}
/* Like the book list's rows: check column, label, then the menu chevron. */
.filter-row {
  display: flex;
  align-items: center;
  height: 26px;
  color: var(--text-primary);
  font-size: 12px;
}
.filter-row:hover,
.filter-row.open { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.filter-row-check {
  /* The book list's check column width (CommentaryFilterList .book-check-btn). */
  width: 28px;
  align-self: stretch;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: 0;
  background: none;
  font-size: 11px;
  color: var(--accent-color);
}
.filter-row-check.toggle { cursor: pointer; }
.filter-row-check.toggle:hover { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.filter-row-open {
  flex: 1;
  align-self: stretch;
  display: flex;
  align-items: center;
  gap: 4px;
  /* The book list's title spacing (CommentaryFilterList .book-title-btn: 8px). */
  padding: 0 8px;
  border: none;
  border-radius: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 12px;
  text-align: start;
  cursor: pointer;
}
.filter-row-label { flex: 1; white-space: nowrap; }
.filter-row-chevron { flex-shrink: 0; width: 10px; height: 10px; opacity: 0.7; }
/* A row's side button (toggle all, +, delete): a plain icon button, a row high. */
.side-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 4px;
  color: var(--text-secondary);
}
.side-btn:hover { color: var(--text-primary); }
/* A group's ✕ shows only while its row (or the ✕ itself) is hovered or it has keyboard focus. */
.side-btn.on-hover { opacity: 0; }
.filter-row:hover + .side-btn.on-hover,
.side-btn.on-hover:hover,
.side-btn.on-hover:focus-visible { opacity: 1; }
</style>

<style>
/* Unscoped: the menu is teleported to the host window's body. As wide as its rows (no ellipsis). */
.commentary-scope-menu {
  position: fixed;
  min-width: 160px;
  overflow-y: auto;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
  z-index: 9999;
  padding: 4px 0;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}
.scope-menu-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: 0;
  background: none;
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  text-align: start;
  cursor: pointer;
}
.scope-menu-row:hover { background: var(--hover-bg); }
div.scope-menu-row { padding: 0; }
.scope-menu-pick {
  flex: 1;
  align-self: stretch;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  border: none;
  border-radius: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 12px;
  text-align: start;
  cursor: pointer;
}
/* Second level: indented under its category. */
.scope-menu-row.sub .scope-menu-pick { padding-inline-start: 28px; }
.scope-menu-expander {
  width: 24px;
  align-self: stretch;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: 0;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.scope-menu-expander:hover { color: var(--text-primary); background: var(--hover-bg); }
.scope-menu-expander svg { width: 10px; height: 10px; transition: transform 150ms; transform: rotate(90deg); }
.scope-menu-expander.open svg { transform: rotate(0deg); }
.scope-menu-row.whole { border-bottom: 1px solid var(--border-color); }
.scope-menu-label { white-space: nowrap; }
/* The same ✓ / – as the filter rows and the book list: a text mark in the accent colour. */
.scope-menu-check { flex-shrink: 0; width: 16px; text-align: center; font-size: 11px; color: var(--accent-color); }
</style>
