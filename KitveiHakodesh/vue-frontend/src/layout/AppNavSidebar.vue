<script setup lang="ts">
import { computed, inject, ref, useId, watch } from 'vue'
import {
  IconPinOff20Regular,
  IconMoreHorizontal24Regular,
  IconChevronDoubleLeft20Regular,
  IconChevronDoubleRight20Regular,
} from '@iconify-prerendered/vue-fluent'
import { APP_NAV_SETTINGS_ITEM } from './appNavItems'
import { APP_NAV_UPDATE_KEY, useAppNavUpdateItem } from './appNavUpdateItem'
import AppNavSidebarOverflowMenu from './AppNavSidebarOverflowMenu.vue'
import { useAppNavSidebarOverflow } from './useAppNavSidebarOverflow'
import { isNavSidePanelAvailable, useNavSidePanel } from './useNavSidePanel'
import { useAppNavigation } from '@/composables/useAppNavigation'
import { useSettingsStore } from '@/stores/settingsStore'
import { useI18n } from 'vue-i18n'
import { isVstoEnvironment } from '@/webview-host/bridge'

const { t } = useI18n()

// The nav dropdown's items, always on. Same list, same order, same actions - the only
// difference is that a row here is its icon alone with the label as its tooltip, because
// the rail is deliberately too narrow for text. Whether it is showing is a setting
// (settingsStore), so it survives a restart.
const { navigateInNewTab } = useAppNavigation()
const settingsStore = useSettingsStore()

// The expand toggle: while the side panel is open, a destination that is a page shows in
// the panel instead of opening a tab (useNavSidePanel); the rest (the file picker) stay actions.
const sidePanel = useNavSidePanel()
function openDestination(label: string) {
  if (!sidePanel.tryShow(label)) void navigateInNewTab(label)
}

// Home and workspaces are both deliberately NOT on the rail: they live in the title bar,
// side by side, and only there. The hamburger moves in here
// while the rail is up because it is about the rail, so the rail can
// speak for it - but home is a destination and workspaces is a picker, and each had one
// place already. What is left on the rail is the destinations and its own controls.

/** The rail's own sheet - the surface the overflow flyout must open beside, never over. */
const navPanelEl = ref<HTMLElement | null>(null)

// ── Vertical overflow ─────────────────────────────────────────────────────────
//
// Buttons a too-short rail cannot fit collapse, bottom-up, into a "more" button whose
// flyout lists them with their labels. The one exception is the hide button, which keeps
// the rail's floor - it is the only way to close the rail, and a control that vanished
// exactly when the rail got cramped would trap it open. The composable owns the fit
// arithmetic and the flat key list; what stays here is the flyout's state and what each
// collapsed row does when picked.
// The update button (Windows' orange dot as a rail button): present only while an update
// is downloading, ready or installing; a click installs. It leads the controls group so
// the collapse folds it away last, and while it IS folded away the more button wears its
// dot, so a cramped rail still says an update is waiting.
const { item: updateItem, install: installUpdate } = useAppNavUpdateItem()
const isUpdateButtonVisible = computed(() => updateItem.value !== null)

const { hasNavOverflow, railButtonVisible, visibleNavItems, overflowedRailKeys } =
  useAppNavSidebarOverflow(navPanelEl, isUpdateButtonVisible)

// Each coloured destination's glyph is painted with a gradient of its own colour, the way the
// settings glyph (fluent-color) is: lighter top-left, darker bottom-right. One gradient per
// colour, ids unique per rail instance - url(#id) resolves to the document's first match.
const gradientIdBase = `nav-gradient-${useId()}`
const navGradients = computed(() => {
  const colors = [...new Set(visibleNavItems.value.map((item) => item.color).filter((c): c is string => !!c))]
  return colors.map((color, index) => ({ color, id: `${gradientIdBase}-${index}` }))
})
function navIconStyle(color: string | undefined): Record<string, string> {
  if (!color) return {}
  const gradient = navGradients.value.find((g) => g.color === color)
  return gradient ? { color, '--nav-icon-fill': `url(#${gradient.id})` } : { color }
}

const isUpdateCollapsed = computed(
  () => isUpdateButtonVisible.value && !railButtonVisible(APP_NAV_UPDATE_KEY),
)

const overflowOpen = ref(false)
const overflowButtonEl = ref<HTMLElement | null>(null)

// Every collapsed row's action lives here, not in the flyout - it renders the rows and
// reports the picked key back. A key with no branch is a destination (settings included),
// keyed by its label, which IS the routing key.
function onOverflowRowSelect(key: string) {
  if (key === APP_NAV_UPDATE_KEY) void installUpdate()
  else openDestination(key)
}

// A resize that gives the room back unmounts the more button - its flyout must not be
// left floating beside a button that no longer exists.
watch(hasNavOverflow, (has) => {
  if (!has) overflowOpen.value = false
})
</script>

<template>
  <!-- The strip holds the width in the layout; the panel inside it is the docked rail,
       filling it edge to edge. -->
  <div class="nav-sidebar" :class="{ 'nav-sidebar--compact': isVstoEnvironment }">
    <svg class="nav-gradient-defs" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient v-for="g in navGradients" :id="g.id" :key="g.id" x1="1" y1="1" x2="0" y2="0">
          <stop offset="0" :style="{ stopColor: `color-mix(in oklch, ${g.color} 96%, black)` }" />
          <stop offset="1" :style="{ stopColor: `color-mix(in oklch, ${g.color} 71%, white)` }" />
        </linearGradient>
      </defs>
    </svg>
    <nav ref="navPanelEl" class="nav-panel">
      <button
        v-for="item in visibleNavItems"
        :key="item.label"
        class="nav-btn"
        tabindex="-1"
        :title="`${item.text}${item.shortcut ? ` (${item.shortcut})` : ''}
${item.description}`"
        @click="openDestination(item.label)"
      >
        <component :is="item.icon" :class="{ 'nav-icon--gradient': !!item.color }" :style="navIconStyle(item.color)" />
      </button>
      <!-- Space is what separates the destinations from the rail's own controls - a rule
           here would cut the one surface into two. A real element rather than an auto
           margin, and every button below it on the same 38px pitch as those above: the
           overflow arithmetic (useAppNavSidebarOverflow) counts every child on one pitch,
           and even at zero height this spacer costs the one extra flex gap it budgets. -->
      <div class="nav-spacer" />
      <button
        v-if="updateItem && railButtonVisible(APP_NAV_UPDATE_KEY)"
        class="nav-btn nav-btn--update"
        :style="{ '--update-color': updateItem.color }"
        :disabled="updateItem.disabled"
        tabindex="-1"
        aria-live="polite"
        :title="updateItem.title"
        @click="installUpdate()"
      >
        <component :is="updateItem.icon" />
      </button>
      <button
        v-if="railButtonVisible(APP_NAV_SETTINGS_ITEM.label)"
        class="nav-btn"
        tabindex="-1"
        :title="`${APP_NAV_SETTINGS_ITEM.text} (${APP_NAV_SETTINGS_ITEM.shortcut})`"
        @click="openDestination(APP_NAV_SETTINGS_ITEM.label)"
      >
        <component :is="APP_NAV_SETTINGS_ITEM.icon" />
      </button>
      <!-- Stands in for the collapsed tail above it, directly over the hide button. Only
           rendered while something has overflowed. -->
      <button
        v-if="hasNavOverflow"
        ref="overflowButtonEl"
        class="nav-btn"
        :class="{ 'nav-btn--on': overflowOpen, 'nav-btn--dot': isUpdateCollapsed }"
        :style="isUpdateCollapsed && updateItem ? { '--update-color': updateItem.color } : undefined"
        tabindex="-1"
        :title="isUpdateCollapsed && updateItem ? `${t('layout.moreItems')}
${updateItem.text}` : t('layout.moreItems')"
        :aria-expanded="overflowOpen"
        @click="overflowOpen = !overflowOpen"
      >
        <IconMoreHorizontal24Regular />
      </button>
      <!-- Never collapses, and keeps the floor: this is the only POINTER way to close the
           rail - the menu row that opened it is gone while the rail is up (AppTitleBar
           drops the hamburger and Ctrl+M) - so a rail short enough to fold it away would
           be a rail no mouse could close. Ctrl+Shift+M closes it from the keyboard; that
           branch runs before toggleNavDropdown's rail-open guard, so unlike plain Ctrl+M
           it stays live while the rail is up. -->
      <!-- Pinned like the hide button below it: it switches the rail between icons and the
           side panel, so it must never fold away into the more flyout. -->
      <button
        class="nav-btn nav-btn-sm"
        tabindex="-1"
        :title="t('layout.hideSidebar')"
        @click="settingsStore.setNavSidebarVisible(false)"
      >
        <IconPinOff20Regular />
      </button>
      <button
        v-if="isNavSidePanelAvailable"
        class="nav-btn"
        tabindex="-1"
        :title="sidePanel.isOpen.value ? t('layout.collapseSidePanel') : t('layout.expandSidePanel')"
        :aria-pressed="sidePanel.isOpen.value"
        @click="sidePanel.toggle()"
      >
        <IconChevronDoubleRight20Regular v-if="sidePanel.isOpen.value" />
        <IconChevronDoubleLeft20Regular v-else />
      </button>
    </nav>
    <!-- `keep-clear-of` is the rail itself: the flyout opens beside it, never over it, even
         in a window too narrow for both - there the panel narrows instead. -->
    <AppNavSidebarOverflowMenu
      v-model:open="overflowOpen"
      :anchor="overflowButtonEl"
      :keep-clear-of="navPanelEl"
      :collapsed-keys="overflowedRailKeys"
      @select="onOverflowRowSelect"
    />
  </div>
</template>

<style scoped>
/* The strip is what occupies the layout; the panel inside it is the absolutely-positioned
   sheet that fills it.

   Panel sizing is taken from where the reference's hover background actually lands: the
   item is the 24px glyph plus a 4px inset all round - 32px - and the panel is that plus a
   6px gutter each side, 44px. The item is NOT the full width of the panel; that reading
   came from the icon spacing rather than from the hover band, and made every target 12px
   too big. The vertical gap between items is what is left of the 44px pitch. */
.nav-sidebar {
  --nav-panel-width: 44px;
  /* The VERTICAL inset, and the gap between buttons. Deliberately not shared with the
     inline axis: it is half of the pitch the overflow arithmetic mirrors, so it must not
     move when the rail goes compact. */
  --nav-panel-inset: 6px;
  --nav-panel-inline-inset: 6px;
  --nav-btn-width: 32px;
  --nav-glyph-size: 24px;
  --nav-glyph-size-sm: 20px;
  position: relative;
  flex-shrink: 0;
  /* The panel fills the strip edge to edge, so there is no gap beside it to paint. */
  width: var(--nav-panel-width);
  /* Above the content panel it sits over. */
  z-index: 20;
}

/* The app menu as a rail docked to the shell's edge, its full height: the
   chrome surface itself, with no frame, radius or margin, so it reads as the window's frame
   running down one side and continuing the title bar.

   Icons only, and it stays that way: the labels live in the tooltips, and the panel does
   not widen on hover. A width that changed under the pointer moved every icon the moment
   you went to click one.

   The 32px button and this 6px gap are mirrored as constants in useAppNavSidebarOverflow -
   change either here, change it there. */
.nav-panel {
  position: absolute;
  /* PHYSICAL top/bottom/right, deliberately, not the logical inset-* properties: the
     document is dir=rtl, where the logical end edge maps to the physical LEFT - which
     pinned the wrong side. The panel is docked to a physical edge of the window, so the
     physical property is the one that says it. */
  top: 0;
  bottom: 0;
  inset-inline-start: 0;
  width: var(--nav-panel-width);
  display: flex;
  flex-direction: column;
  /* The first button sits right under the title bar (VS Code's activity bar): only 2px on
     top. Mirrored as NAV_PANEL_VERTICAL_CHROME in useAppNavSidebarOverflow. */
  padding: 2px var(--nav-panel-inline-inset) var(--nav-panel-inset);
  gap: var(--nav-panel-inset);
  /* The chrome surface, same as the title bar, so the two read as one continuous surface.
     A tinted strip (the address bar's tint) looked darker beside the white page. */
  background: var(--bg-secondary);
  overflow-y: auto;
  scrollbar-width: none;
}
.nav-panel::-webkit-scrollbar {
  display: none;
}

/* The empty stretch between the destinations and the controls. It takes whatever height is
   spare, so when the rail is short it is exactly zero and the column is packed - which is
   precisely when the overflow collapse starts. */
.nav-spacer {
  flex: 1 1 0;
  min-height: 0;
}

.nav-btn {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  /* 32px square at full size: the glyph plus an even 4px inset, which is exactly the hover
     band in the reference. Keeps the app's 4px radius - the band is a rounded square, not a
     full-width stripe. The compact rail narrows it; see the container query at the end. */
  width: var(--nav-btn-width);
  /* Pinned at 32, never a var: this is the NAV_BUTTON_HEIGHT the overflow arithmetic
     mirrors. The compact rail narrows and nothing else, so how many buttons fit is the
     same answer at every width. */
  height: 32px;
  border-radius: 4px;
  flex-shrink: 0;
}
/* 24px is the size these glyphs are drawn for (documentIcons hands out icon24), so they
   land on the pixel grid instead of being a shrunken 24. The colour is inherited because
   theme.css pins `svg { color: ... }`, which otherwise cuts the glyph off from the
   button's own colour and the hover colour never reaches it; the colourful items set
   their colour inline, which still wins over this. */
.nav-btn svg {
  width: var(--nav-glyph-size);
  height: var(--nav-glyph-size);
  color: inherit;
}

/* The gradient's defs only: takes no room. Not display:none - gradients inside a
   display:none subtree are not painted. */
.nav-gradient-defs {
  position: absolute;
  width: 0;
  height: 0;
  overflow: hidden;
}
/* Only the shapes painted in the glyph's colour (fill="currentColor"; CSS fill outranks the
   attribute). Never every path: a mask's black/white paths (IconHebrewBooks) would be refilled
   and the cut-outs washed out. */
.nav-icon--gradient :deep([fill="currentColor"]) {
  fill: var(--nav-icon-fill, currentColor);
}

/* Glyphs Fluent only ships at 20 (the double chevron) are drawn at
   20 rather than scaled up to the rail's 24. */
.nav-btn-sm svg {
  width: var(--nav-glyph-size-sm);
  height: var(--nav-glyph-size-sm);
}

/* The update button paints its glyph in the update's colour (accent, then orange, then red
   as it ages); it is the rail's whole signal, so nothing else on the button changes. */
.nav-btn--update svg {
  color: var(--update-color);
}
.nav-btn--update:disabled {
  cursor: default;
  opacity: 0.6;
}

/* The more button standing in for a folded-away update button carries its dot. */
.nav-btn--dot {
  position: relative;
}
.nav-btn--dot::after {
  content: '';
  position: absolute;
  top: 4px;
  inset-inline-end: 4px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--update-color);
  box-shadow: 0 0 0 2px var(--bg-secondary);
}

/* Held down while its submenu is up, so the rail says which button the panel belongs to. */
.nav-btn--on {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}

/* The compact rail. A pane narrow enough that 44px of it is a real share of the reading
   width gets the same rail drawn tighter: a 26px target on a 4px gutter, 36px overall, with
   the glyphs dropped a size so they still sit in their target rather than filling it edge
   to edge. Everything else - the order, the tooltips, the flyout - is unchanged.

   `app-pane` is the shell's width, not the window's (AppShell declares it).

   Only the inline axis moves. The button height, the vertical padding and the gap are what
   useAppNavSidebarOverflow mirrors to decide how many buttons fit, so touching them here
   would make the two disagree and hide a button behind a scrollbar that is deliberately
   invisible. Narrower, never shorter. */
@container app-pane (max-width: 480px) {
  .nav-sidebar {
    --nav-panel-width: 36px;
    --nav-panel-inline-inset: 4px;
    --nav-btn-width: 26px;
    --nav-glyph-size: 20px;
    --nav-glyph-size-sm: 18px;
  }
}

/* The Word side pane always draws the compact rail, however wide the pane is dragged. */
.nav-sidebar.nav-sidebar--compact {
  --nav-panel-width: 36px;
  --nav-panel-inline-inset: 4px;
  --nav-btn-width: 26px;
  --nav-glyph-size: 20px;
  --nav-glyph-size-sm: 18px;
}
</style>
