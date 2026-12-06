<script setup lang="ts">
// Edge-style settings: a sidebar of categories (title, search, icon rows) and a
// pane that shows ONE category at a time as white cards on a soft grey page.
// Typing in the search shows every matching category at once, each with its own
// small header; clicking a category clears the search and opens that page.
import { useHostWindow, onNextHostFrame } from '@/composables/detachedWindow/hostWindow'
import { ref, computed, watch, nextTick, onMounted } from 'vue'
import { useEventListener } from '@vueuse/core'
import { IconSearch20Regular, IconNavigation20Regular, IconDismiss16Regular } from '@iconify-prerendered/vue-fluent'
import { useDropdownClose } from '@/composables/useDropdownClose'
import {
  getSettingsScrollTop,
  setSettingsScrollTop,
  getSettingsSearchQuery,
  setSettingsSearchQuery,
  getSettingsActiveSection,
  setSettingsActiveSection,
} from './settingsViewMemory'
import { useSettingsSearch } from './useSettingsSearch'
import { provideSettingsCardStyle } from './settingsCardStyle'
import SettingsPageSideNav from './SettingsPageSideNav.vue'
import SettingsPageThemeAndApplicationSection from './SettingsPageThemeAndApplicationSection.vue'
import SettingsPageBookAndCommentaryDisplaySection from './SettingsPageBookAndCommentaryDisplaySection.vue'
import SettingsPageCensorDivineNamesSection from './SettingsPageCensorDivineNamesSection.vue'
import SettingsPageCalendarSection from './SettingsPageCalendarSection.vue'
import SettingsPageUpdatesSection from './SettingsPageUpdatesSection.vue'
import SettingsPageHebrewBooksSection from './SettingsPageHebrewBooksSection.vue'
import SettingsPageSearchIndexSection from './SettingsPageSearchIndexSection.vue'
import SettingsPageLocalFileSearchSection from './SettingsPageLocalFileSearchSection.vue'
import SettingsPageBookLibrarySection from './SettingsPageBookLibrarySection.vue'
import SettingsPageResetSection from './SettingsPageResetSection.vue'
import SettingsPageKeyboardShortcutsSection from './SettingsPageKeyboardShortcutsSection.vue'
import SettingsPageAboutSection from './SettingsPageAboutSection.vue'

const hostWindow = useHostWindow()
provideSettingsCardStyle()

const scrollContainerRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const { searchQuery, getSectionNavEntries } = useSettingsSearch(scrollContainerRef)

// Restored at setup so the input renders with the query on the first paint.
searchQuery.value = getSettingsSearchQuery()

const navEntries = ref<{ id: string; label: string }[]>([])
const activeSection = ref(getSettingsActiveSection())
const isSearching = computed(() => searchQuery.value.trim() !== '')
const noResults = ref(false)

const activeLabel = computed(
  () => navEntries.value.find((e) => e.id === activeSection.value)?.label ?? '',
)

// ── Narrow screen: the sidebar becomes a drawer ──────────────────────────────
const drawerOpen = ref(false)
const drawerToggleRef = ref<HTMLElement | null>(null)
const sideNavWrapRef = ref<HTMLElement | null>(null)
const { justClosed } = useDropdownClose(sideNavWrapRef, () => { drawerOpen.value = false }, {
  toggleButton: drawerToggleRef,
  fitToViewport: false,
  // The sidebar is always mounted (it is the drawer on narrow screens), so the
  // outside-click watch must run only while the drawer is open: otherwise a
  // click on the toggle while closed counts as "just closed" and is swallowed.
  enabled: () => drawerOpen.value,
})
function toggleDrawer() {
  if (justClosed.value) return
  drawerOpen.value = !drawerOpen.value
}

// ── One category at a time ───────────────────────────────────────────────────
// Sections are marked, not unmounted: the search walks the rendered DOM text of
// every section, so all of them must stay rendered.
function applyCategoryVisibility() {
  const container = scrollContainerRef.value
  if (!container) return
  for (const el of container.querySelectorAll<HTMLElement>('[data-section]')) {
    if (el.parentElement?.closest('[data-section]')) continue
    const inactive = !isSearching.value && el.dataset.section !== activeSection.value
    el.toggleAttribute('data-section-inactive', inactive)
  }
}

async function updateNoResults() {
  // useSettingsSearch filters on its own nextTick; wait for it.
  await nextTick()
  await nextTick()
  const container = scrollContainerRef.value
  noResults.value = !!container && isSearching.value &&
    !container.querySelector('[data-section]:not([data-section-hidden])')
}

// ── Saved view state ─────────────────────────────────────────────────────────
let restoringScroll = false

useEventListener(scrollContainerRef, 'scroll', () => {
  if (restoringScroll) return
  const el = scrollContainerRef.value
  if (el) setSettingsScrollTop(el.scrollTop)
})

watch(searchQuery, (query) => {
  setSettingsSearchQuery(query)
  setSettingsScrollTop(0)
  if (scrollContainerRef.value) scrollContainerRef.value.scrollTop = 0
  applyCategoryVisibility()
  updateNoResults()
})

watch(activeSection, (id) => {
  setSettingsActiveSection(id)
  applyCategoryVisibility()
})

function focusSearchInput() {
  const input = searchInputRef.value
  if (!input) return
  const caret = searchQuery.value.length
  const focusAtEnd = () => {
    input.focus({ preventScroll: true })
    input.setSelectionRange(caret, caret)
  }
  if (hostWindow.document.hasFocus()) focusAtEnd()
  else useEventListener(hostWindow, 'focus', focusAtEnd, { once: true })
}

onMounted(() => {
  focusSearchInput()
  nextTick(() => {
    navEntries.value = getSectionNavEntries()
    if (!navEntries.value.some((e) => e.id === activeSection.value)) {
      activeSection.value = navEntries.value[0]?.id ?? ''
    }
    applyCategoryVisibility()
    updateNoResults()

    const saved = getSettingsScrollTop()
    const el = scrollContainerRef.value
    if (saved > 0 && el) {
      restoringScroll = true
      el.scrollTop = saved
      onNextHostFrame(() => { restoringScroll = false })
    }
  })
})

function openCategory(sectionId: string) {
  drawerOpen.value = false
  searchQuery.value = ''
  activeSection.value = sectionId
  setSettingsScrollTop(0)
  if (scrollContainerRef.value) scrollContainerRef.value.scrollTop = 0
}

function clearSearch() {
  searchQuery.value = ''
  searchInputRef.value?.focus()
}
</script>

<template>
  <div class="settings-page office-controls" :class="{ searching: isSearching }">

    <div ref="sideNavWrapRef" class="side-nav-wrap" :class="{ open: drawerOpen }">
      <SettingsPageSideNav
        :entries="navEntries"
        :active-id="isSearching ? '' : activeSection"
        @navigate="openCategory"
      />
    </div>

    <div ref="scrollContainerRef" class="settings-body">
      <div class="settings-body-inner">

        <!-- Sticky search bar over the content area -->
        <div class="pane-toolbar">
          <div class="search-box">
            <!-- narrow pane: the nav drawer button sits inside the bar, at its start -->
            <button
              ref="drawerToggleRef"
              class="drawer-toggle"
              :aria-label="$t('settings.page.nav')"
              @click="toggleDrawer"
            >
              <IconNavigation20Regular />
            </button>
            <input
              ref="searchInputRef"
              v-model="searchQuery"
              class="search-input"
              type="search"
              :placeholder="$t('settings.page.searchPlaceholder')"
              autocomplete="off"
            />
            <button
              v-if="searchQuery"
              class="search-clear"
              :aria-label="$t('fullTextSearch.clear')"
              @click="clearSearch"
            >
              <IconDismiss16Regular />
            </button>
            <IconSearch20Regular class="search-icon" />
          </div>
        </div>

        <header class="pane-header">
          <h2 class="pane-title">
            {{ isSearching ? $t('settings.page.title') : activeLabel }}
          </h2>
        </header>

        <p v-if="noResults" class="no-results">{{ $t('settings.page.noResults') }}</p>

        <SettingsPageThemeAndApplicationSection />
        <SettingsPageBookAndCommentaryDisplaySection />
        <SettingsPageCensorDivineNamesSection />
        <SettingsPageCalendarSection />
        <SettingsPageBookLibrarySection />
        <SettingsPageSearchIndexSection />
        <SettingsPageHebrewBooksSection />
        <SettingsPageLocalFileSearchSection />
        <SettingsPageResetSection />
        <SettingsPageUpdatesSection />
        <SettingsPageKeyboardShortcutsSection />
        <SettingsPageAboutSection />

      </div>
    </div>

  </div>
</template>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: row;
  height: 100%;
  position: relative;
  overflow: hidden; /* the closed drawer sits just past the edge */
  container: settings-page / inline-size;
  /* The soft page tint behind the white cards. */
  background: var(--bg-toolbar);
}

.side-nav-wrap {
  flex-shrink: 0;
  height: 100%;
}

.settings-body {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

.settings-body-inner {
  max-width: 800px;
  margin: 0 auto;
  padding: 20px 32px 48px;
  box-sizing: border-box;
}

.pane-toolbar {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: -20px -32px 0;
  padding: 20px 32px 12px;
  /* Same tint as the page so cards slide under it cleanly. */
  background: var(--bg-toolbar);
}
.pane-toolbar .search-box {
  flex: 1;
  min-width: 0;
}

/* The page title sits right above its first card, exactly like a group title above its card. */
.pane-header {
  display: flex;
  align-items: center;
  margin: 16px 0 0;
}

/* its look is the one settings header style (global block below) */
.pane-title {
  margin: 0;
  font: inherit;
  color: inherit;
}

.drawer-toggle {
  display: none;
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  margin-inline-start: -6px;
  padding: 0;
  align-items: center;
  justify-content: center;
  color: var(--text-primary);
  background: transparent;
  border: none;
  border-radius: 999px;
}
.drawer-toggle svg {
  width: 16px;
  height: 16px;
}
.drawer-toggle:hover {
  background: color-mix(in srgb, var(--text-primary) 12%, transparent);
}

.no-results {
  margin: 40px 0;
  text-align: center;
  font-size: 14px;
  color: var(--text-secondary);
}

/* ── Search box: the home page search pill ── */
.search-box {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding-inline: 10px;
  /* made like the cards: their fill and 12px corners, no border */
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
  border: none;
  border-radius: 12px;
  box-sizing: border-box;
}
.search-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  color: var(--text-secondary);
}
.search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  background: none;
  border: none;
  outline: none;
  font-size: 13px;
  color: var(--text-primary);
}
.search-input::placeholder {
  color: var(--text-secondary);
  opacity: 0.7;
}
.search-input::-webkit-search-cancel-button {
  display: none;
}
.search-clear {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  background: transparent;
  border: none;
  border-radius: 3px;
}
.search-clear:hover {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
  color: var(--text-primary);
}

/* ── Narrow: sidebar slides over as a drawer ── */
@container settings-page (max-width: 860px) {
  .drawer-toggle {
    display: flex;
  }
  .side-nav-wrap {
    position: absolute;
    inset-block: 0;
    inset-inline-start: 0;
    z-index: 20;
    background: var(--bg-toolbar);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
    /* Slides in from, and back out to, its own edge (right in RTL). */
    visibility: hidden;
    translate: -100% 0;
    transition: translate 350ms cubic-bezier(0.25, 0.8, 0.25, 1), visibility 0s linear 350ms;
  }
  .side-nav-wrap:dir(rtl) {
    translate: 100% 0;
  }
  .side-nav-wrap.open {
    visibility: visible;
    translate: 0 0;
    transition: translate 350ms cubic-bezier(0.25, 0.8, 0.25, 1);
  }
  .settings-body-inner {
    padding: 12px 16px 32px;
  }
  .pane-toolbar {
    margin: -12px -16px 0;
    padding: 12px 16px 8px;
  }
}

/* ── Phone width: as every PageCard, the cards blend into the app background ── */
@container settings-page (max-width: 600px) {
  /* In a tab or window: the whole page takes the cards' own fill (over the page tint). */
  .settings-body,
  .pane-toolbar {
    background:
      linear-gradient(color-mix(in srgb, var(--text-primary) 6%, transparent) 0 0),
      var(--bg-toolbar);
  }
  /* In the app's side panel: the plain app background. */
  :global(.nav-side-panel) .settings-body,
  :global(.nav-side-panel) .pane-toolbar {
    background: var(--bg-primary);
  }
}
</style>

<!-- Cards, rows and buttons used by every section component (shared with the book view font dropdown). -->
<style src="./settingsCards.css"></style>
<style src="./officeControls.css"></style>
