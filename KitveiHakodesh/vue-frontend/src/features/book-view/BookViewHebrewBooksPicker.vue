<script setup lang="ts">
/**
 * The scanned-editions panel of the book toolbar (BookViewHebrewBooksEditionsDropdown): a header
 * with a four-way "open in" switch (new tab / in place of the book / right panel / left panel),
 * then the editions as cards - the reader's own first, Otzaria's tractate, the catalog's
 * suggestions - and the two "add" actions as a footer that stays in view.
 * What a card does lives in useBookEditionsChoices (shared with the toolbar's "more" menu).
 * "Add from HebrewBooks" is asked of the host (`add-hebrew-book`): its search window outlives this panel.
 */
import type { Component } from 'vue'
import {
  IconOpen16Regular,
  IconPanelRight16Regular,
  IconPanelLeft16Regular,
  IconAdd16Regular,
  IconFolderOpen16Regular,
  IconDelete16Regular,
} from '@iconify-prerendered/vue-fluent'
import { useBookEditionsChoices } from './useBookEditionsChoices'
import type { HbEditionTarget } from './useHebrewBooksSideEditionMode'
import type { HebrewBooksEdition } from '@/webview-host/queries.types'

const props = defineProps<{ editions: HebrewBooksEdition[]; talmudPdfPath: string | null }>()
const emit = defineEmits<{ picked: []; 'add-hebrew-book': [] }>()

const {
  sideBySide: { isSideBySideAvailable, target },
  userEditions,
  visibleEditions,
  isShownSideBySide,
  detailsFor,
  unavailableReason,
  openHebrewBooksEdition,
  openUserItem,
  openTalmud,
  removeUserItem,
  addPdfFromComputer,
} = useBookEditionsChoices(() => props.editions, () => props.talmudPdfPath, () => emit('picked'))

const TARGETS: { value: HbEditionTarget; icon: Component; labelKey: string }[] = [
  { value: 'tab', icon: IconOpen16Regular, labelKey: 'bookView.hebrewBooks.openInTab' },
  { value: 'right', icon: IconPanelRight16Regular, labelKey: 'bookView.hebrewBooks.openInRight' },
  { value: 'left', icon: IconPanelLeft16Regular, labelKey: 'bookView.hebrewBooks.openInLeft' },
]
</script>

<template>
  <div class="hb-picker" dir="rtl">
    <header v-if="isSideBySideAvailable" class="hb-head" @click.stop>
      <span class="hb-head-label">{{ $t('bookView.hebrewBooks.openIn') }}</span>
      <div class="hb-switch" role="radiogroup" :aria-label="$t('bookView.hebrewBooks.openIn')">
        <button
          v-for="choice in TARGETS"
          :key="choice.value"
          class="hb-switch-btn"
          :class="{ on: target === choice.value }"
          role="radio"
          :aria-checked="target === choice.value"
          :title="$t(choice.labelKey)"
          @click="target = choice.value"
        >
          <component :is="choice.icon" />
        </button>
      </div>
    </header>

    <div class="hb-body">
      <template v-if="userEditions.length">
        <div v-for="item in userEditions" :key="item.id" class="hb-card-wrap">
          <button
            class="hb-card"
            :class="{ off: !!unavailableReason(item) }"
            :aria-disabled="!!unavailableReason(item) || undefined"
            :title="unavailableReason(item) || item.filePath || item.title"
            @click="openUserItem(item)"
          >
            <span class="hb-title">{{ item.title }}</span>
            <span v-if="unavailableReason(item)" class="hb-meta">{{ unavailableReason(item) }}</span>
          </button>
          <button class="hb-remove" :title="$t('bookView.hebrewBooks.remove')" :aria-label="$t('bookView.hebrewBooks.remove')" @click.stop="removeUserItem(item)">
            <IconDelete16Regular />
          </button>
        </div>
      </template>

      <button v-if="talmudPdfPath" class="hb-card" :title="talmudPdfPath" @click="openTalmud">
        <span class="hb-title">{{ $t('bookView.hebrewBooks.otzariaTalmud') }}</span>
      </button>

      <template v-if="visibleEditions.length">
        <div v-if="userEditions.length || talmudPdfPath" class="hb-separator" role="separator" />
        <button
          v-for="edition in visibleEditions"
          :key="edition.id"
          class="hb-card"
          :class="{ shown: isShownSideBySide(edition) }"
          :aria-current="isShownSideBySide(edition) || undefined"
          :title="edition.title"
          @click="openHebrewBooksEdition(edition)"
        >
          <span class="hb-title-line">
            <span class="hb-title">{{ edition.title }}</span>
            <span v-if="edition.isBest" class="hb-pill best">{{ $t('bookView.hebrewBooks.recommended') }}</span>
            <span v-if="!edition.isCertain" class="hb-pill">{{ $t('bookView.hebrewBooks.possibleMatch') }}</span>
          </span>
          <span v-if="detailsFor(edition)" class="hb-meta">{{ detailsFor(edition) }}</span>
        </button>
      </template>
    </div>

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

/* ── Header: the four-way "open in" switch ── */
.hb-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 0 10px;
  border-bottom: 1px solid var(--border-color);
}
.hb-switch {
  display: flex;
  flex-shrink: 0;
}
.hb-switch-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 22px;
  padding: 0;
  border-radius: 3px;
  color: var(--text-secondary);
}
.hb-switch-btn:hover {
  color: var(--text-primary);
}
.hb-switch-btn.on {
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}
.hb-head-label {
  min-width: 0;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
.hb-card-wrap .hb-card {
  padding-inline-end: 28px;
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
.hb-remove {
  position: absolute;
  inset-inline-end: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 3px;
  color: var(--text-secondary);
}
.hb-card-wrap:hover .hb-remove,
.hb-remove:focus-visible {
  display: flex;
}
.hb-remove:hover {
  color: var(--status-danger);
  background: color-mix(in srgb, var(--status-danger) 12%, transparent);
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
