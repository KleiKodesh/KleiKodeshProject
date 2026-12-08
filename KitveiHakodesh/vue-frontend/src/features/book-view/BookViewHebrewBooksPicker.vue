<script setup lang="ts">
/**
 * The scanned-editions panel of the book toolbar (BookViewHebrewBooksEditionsDropdown): the
 * editions as cards (a pick opens beside the book, in the tab's second pane, or in a new tab) - the reader's own first, Otzaria's tractate, the catalog's
 * suggestions - and the two "add" actions as a footer that stays in view.
 * What a card does lives in useBookEditionsChoices (shared with the toolbar's "more" menu).
 * "Add from HebrewBooks" is asked of the host (`add-hebrew-book`): its search window outlives this panel.
 * Where a pick opens - beside the book or in a new tab - follows the switch at the panel's foot;
 * Ctrl+click or the row's hover button opens it the other way this once.
 */
import {
  IconAdd16Regular,
  IconFolderOpen16Regular,
  IconDelete16Regular,
  IconOpen16Regular,
  IconSplitVertical16Regular,
} from '@iconify-prerendered/vue-fluent'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { hasNativeChromeTabs } from '@/webview-host/bridge'
import { useBookEditionsChoices } from './useBookEditionsChoices'
import type { HebrewBooksEdition } from '@/webview-host/queries.types'

const props = defineProps<{ editions: HebrewBooksEdition[]; talmudPdfPath: string | null }>()
const emit = defineEmits<{ picked: []; 'add-hebrew-book': [] }>()

const {
  userEditions,
  visibleEditions,
  isShownBeside,
  detailsFor,
  unavailableReason,
  openHebrewBooksEdition,
  openUserItem,
  openTalmud,
  removeUserItem,
  addPdfFromComputer,
} = useBookEditionsChoices(() => props.editions, () => props.talmudPdfPath, () => emit('picked'))

const { editionsInNewTab } = storeToRefs(useSettingsStore())
const { t } = useI18n()
/** The hover button opens the way the switch does not. */
const otherWayLabel = computed(() => t(editionsInNewTab.value ? 'bookView.hebrewBooks.openBeside' : 'bookView.hebrewBooks.openInNewTab'))

/** Ctrl (or Cmd) held: open the other way this once. Only where there are tabs. */
function isOther(event: MouseEvent): boolean {
  return hasNativeChromeTabs && (event.ctrlKey || event.metaKey)
}
</script>

<template>
  <div class="hb-picker" dir="rtl">
    <div class="hb-body">
      <template v-if="userEditions.length">
        <div v-for="item in userEditions" :key="item.id" class="hb-card-wrap">
          <button
            class="hb-card"
            :class="{ off: !!unavailableReason(item) }"
            :aria-disabled="!!unavailableReason(item) || undefined"
            :title="unavailableReason(item) || item.filePath || item.title"
            @click="openUserItem(item, isOther($event))"
          >
            <span class="hb-title">{{ item.title }}</span>
            <span v-if="unavailableReason(item)" class="hb-meta">{{ unavailableReason(item) }}</span>
          </button>
          <span class="hb-row-actions">
            <button v-if="hasNativeChromeTabs && !unavailableReason(item)" class="hb-row-btn" :title="otherWayLabel" :aria-label="otherWayLabel" @click.stop="openUserItem(item, true)">
              <IconSplitVertical16Regular v-if="editionsInNewTab" /><IconOpen16Regular v-else />
            </button>
            <button class="hb-row-btn hb-remove" :title="$t('bookView.hebrewBooks.remove')" :aria-label="$t('bookView.hebrewBooks.remove')" @click.stop="removeUserItem(item)">
              <IconDelete16Regular />
            </button>
          </span>
        </div>
      </template>

      <div v-if="talmudPdfPath" class="hb-card-wrap">
        <button class="hb-card" :title="talmudPdfPath" @click="openTalmud(isOther($event))">
          <span class="hb-title">{{ $t('bookView.hebrewBooks.otzariaTalmud') }}</span>
        </button>
        <span class="hb-row-actions">
          <button v-if="hasNativeChromeTabs" class="hb-row-btn" :title="otherWayLabel" :aria-label="otherWayLabel" @click.stop="openTalmud(true)">
            <IconSplitVertical16Regular v-if="editionsInNewTab" /><IconOpen16Regular v-else />
          </button>
        </span>
      </div>

      <template v-if="visibleEditions.length">
        <div v-if="userEditions.length || talmudPdfPath" class="hb-separator" role="separator" />
        <div v-for="edition in visibleEditions" :key="edition.id" class="hb-card-wrap">
          <button
            class="hb-card"
            :class="{ shown: isShownBeside(edition) }"
            :aria-current="isShownBeside(edition) || undefined"
            :title="edition.title"
            @click="openHebrewBooksEdition(edition, isOther($event))"
          >
            <span class="hb-title-line">
              <span class="hb-title">{{ edition.title }}</span>
              <span v-if="edition.isBest" class="hb-pill best">{{ $t('bookView.hebrewBooks.recommended') }}</span>
              <span v-if="!edition.isCertain" class="hb-pill">{{ $t('bookView.hebrewBooks.possibleMatch') }}</span>
            </span>
            <span v-if="detailsFor(edition)" class="hb-meta">{{ detailsFor(edition) }}</span>
          </button>
          <span class="hb-row-actions">
            <button v-if="hasNativeChromeTabs" class="hb-row-btn" :title="otherWayLabel" :aria-label="otherWayLabel" @click.stop="openHebrewBooksEdition(edition, true)">
              <IconSplitVertical16Regular v-if="editionsInNewTab" /><IconOpen16Regular v-else />
            </button>
          </span>
        </div>
      </template>
    </div>

    <label v-if="hasNativeChromeTabs" class="hb-new-tab" :title="$t('bookView.hebrewBooks.inNewTabHint')">
      <input v-model="editionsInNewTab" type="checkbox" role="switch" class="switch" />
      <span>{{ $t('bookView.hebrewBooks.inNewTab') }}</span>
    </label>
    <footer class="hb-foot">
      <button class="hb-add" @click.stop="addPdfFromComputer"><IconFolderOpen16Regular />{{ $t('bookView.hebrewBooks.addFileShort') }}</button>
      <button class="hb-add" @click="emit('add-hebrew-book')"><IconAdd16Regular />{{ $t('bookView.hebrewBooks.addHebrewBooksShort') }}</button>
    </footer>
  </div>
</template>

<style scoped>
.hb-picker {
  display: flex;
  flex-direction: column;
  /* the other toolbar dropdowns' size: 180-300px wide, 28px rows, 12px text */
  width: 250px;
  max-height: calc(100vh - 90px);
  font-size: 12px;
  color: var(--text-primary);
}

/* ── Rows: flat, no boxes ── */
.hb-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}
.hb-separator {
  height: 1px;
  background: var(--border-color, rgba(0, 0, 0, 0.12));
}
.hb-group {
  padding: 4px 10px 2px;
  font-size: 10px;
  color: var(--text-secondary);
}
.hb-card-wrap {
  position: relative;
  display: flex;
}
.hb-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  flex: 1 1 auto;
  min-width: 0;
  justify-content: center;
  min-height: 28px;
  padding: 2px 10px;
  text-align: start;
  border-radius: 0;
}
.hb-card:hover {
  background: color-mix(in srgb, var(--text-primary) 7%, transparent);
}
.hb-card.shown {
  box-shadow: inset -2px 0 0 var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 8%, transparent);
}
.hb-card.off {
  opacity: 0.55;
  cursor: default;
}
/* room for the hover buttons, kept always so titles do not shift on hover */
.hb-card-wrap .hb-card {
  padding-inline-end: 52px;
}
.hb-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.hb-title {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* A title straight in the row (no tags line): it must not grow to the row's height and sit at its top. */
.hb-card > .hb-title {
  flex: 0 0 auto;
}
.hb-meta {
  font-size: 10px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hb-pill {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 10px;
  line-height: 15px;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.hb-pill.best {
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}
.hb-row-actions {
  position: absolute;
  inset-inline-end: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  gap: 2px;
}
.hb-row-btn {
  display: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 3px;
  color: var(--text-secondary);
}
.hb-card-wrap:hover .hb-row-btn,
.hb-row-btn:focus-visible {
  display: flex;
}
.hb-row-btn:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.hb-remove:hover {
  color: var(--status-danger);
  background: color-mix(in srgb, var(--status-danger) 12%, transparent);
}

/* ── "Open in a new tab" switch ── */
.hb-new-tab {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 10px;
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
  cursor: pointer;
}
.hb-new-tab span {
  flex: 1;
}

/* ── Footer: always in view ── */
.hb-foot {
  display: flex;
  border-top: 1px solid var(--border-color);
}
.hb-add {
  flex: 1 1 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border-radius: 0;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
}
.hb-add:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.hb-add svg {
  flex-shrink: 0;
}
</style>
