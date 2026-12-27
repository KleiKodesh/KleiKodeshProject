<script setup lang="ts">
/**
 * The scanned-editions panel of the book toolbar (BookViewHebrewBooksEditionsDropdown): the
 * editions as cards (a pick opens in the text's place in this tab, beside the book - split view - or in a tab of its own) - the reader's own first, Otzaria's tractate, the catalog's
 * suggestions - and the two "add" actions as a footer that stays in view.
 * What a card does lives in useBookEditionsChoices (shared with the toolbar's "more" menu).
 * "Add from HebrewBooks" is asked of the host (`add-hebrew-book`): its search window outlives this panel.
 * The choice at the panel's foot sets where a pick opens; Ctrl+click opens it in a new tab this once.
 */
import {
  IconAdd16Regular,
  IconFolderOpen16Regular,
  IconDelete16Regular,
  IconCheckmarkCircle16Filled,
} from '@iconify-prerendered/vue-fluent'
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { isVstoEnvironment } from '@/webview-host/bridge'
import { useBookEditionsChoices } from './useBookEditionsChoices'
import type { HebrewBooksEdition } from '@/webview-host/queries.types'

const props = defineProps<{ editions: HebrewBooksEdition[]; talmudPdfPath: string | null; talmudPdfDownloadable: boolean }>()
const emit = defineEmits<{ picked: []; 'add-hebrew-book': []; 'download-talmud': [] }>()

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

const { editionsOpenMode } = storeToRefs(useSettingsStore())
/** Where a pick opens: in the Word pane there is no tab of its own. */
const openModes = computed(() => (['switch', 'split', 'tab'] as const).filter((mode) => mode !== 'tab' || !isVstoEnvironment))

/** Ctrl (or Cmd) held: open the other way this once. Not in the Word pane. */
function isOther(event: MouseEvent): boolean {
  return !isVstoEnvironment && (event.ctrlKey || event.metaKey)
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
          <button class="hb-remove" :title="$t('bookView.hebrewBooks.remove')" :aria-label="$t('bookView.hebrewBooks.remove')" @click.stop="removeUserItem(item)">
            <IconDelete16Regular />
          </button>
        </div>
      </template>

      <button v-if="talmudPdfPath" class="hb-card talmud" :title="talmudPdfPath" @click="openTalmud(isOther($event))">
        <span class="hb-title-line">
          <IconCheckmarkCircle16Filled class="hb-on-disk" :title="$t('bookView.hebrewBooks.onDisk')" :aria-label="$t('bookView.hebrewBooks.onDisk')" />
          <span class="hb-title">{{ $t('bookView.hebrewBooks.otzariaTalmud') }}</span>
          <span class="hb-pill best">{{ $t('bookView.hebrewBooks.recommended') }}</span>
        </span>
      </button>
      <button v-else-if="talmudPdfDownloadable" class="hb-card talmud" @click="emit('picked'); emit('download-talmud')">
        <span class="hb-title-line">
          <span class="hb-title">{{ $t('bookView.hebrewBooks.otzariaTalmud') }}</span>
          <span class="hb-pill best">{{ $t('bookView.hebrewBooks.recommended') }}</span>
        </span>
        <span class="hb-meta">{{ $t('bookView.hebrewBooks.talmudNotOnDisk') }}</span>
      </button>

      <template v-if="visibleEditions.length">
        <div v-if="userEditions.length || talmudPdfPath || talmudPdfDownloadable" class="hb-separator" role="separator" />
        <button
          v-for="edition in visibleEditions"
          :key="edition.id"
          class="hb-card"
          :class="{ shown: isShownBeside(edition) }"
          :aria-current="isShownBeside(edition) || undefined"
          :title="edition.title"
          @click="openHebrewBooksEdition(edition, isOther($event))"
        >
          <span class="hb-title-line">
            <IconCheckmarkCircle16Filled
              v-if="edition.isOnDisk"
              class="hb-on-disk"
              :title="$t('bookView.hebrewBooks.onDisk')"
              :aria-label="$t('bookView.hebrewBooks.onDisk')"
            />
            <span class="hb-title">{{ edition.title }}</span>
            <!-- One recommendation in the list: the tractate's scan, when it is offered. -->
            <span v-if="edition.isBest && !talmudPdfPath && !talmudPdfDownloadable" class="hb-pill best">{{ $t('bookView.hebrewBooks.recommended') }}</span>
            <span v-if="!edition.isCertain" class="hb-pill">{{ $t('bookView.hebrewBooks.possibleMatch') }}</span>
          </span>
          <span v-if="detailsFor(edition)" class="hb-meta">{{ detailsFor(edition) }}</span>
        </button>
      </template>
    </div>

    <div class="hb-open-mode" role="radiogroup" :aria-label="$t('bookView.hebrewBooks.openIn')" :title="$t('bookView.hebrewBooks.openInHint')">
      <span class="hb-open-caption">{{ $t('bookView.hebrewBooks.openIn') }}</span>
      <button
        v-for="mode in openModes"
        :key="mode"
        class="hb-open-choice"
        :class="{ on: editionsOpenMode === mode }"
        role="radio"
        :aria-checked="editionsOpenMode === mode"
        @click="editionsOpenMode = mode"
      >{{ $t(`bookView.hebrewBooks.openMode.${mode}`) }}</button>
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
/* Otzaria's tractate: an offer that stands out, not a heading over the list. */
.hb-card.talmud {
  min-height: 32px;
  font-weight: 600;
  background: color-mix(in srgb, var(--accent-color) 8%, transparent);
}
.hb-card.talmud:hover {
  background: color-mix(in srgb, var(--accent-color) 16%, transparent);
}
.hb-card.talmud .hb-meta,
.hb-card.talmud .hb-pill {
  font-weight: 400;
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
/* Already on this computer (user's HebrewBooks folder or the app cache): opens without a download. */
.hb-on-disk {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  color: var(--status-success, var(--accent-color));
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

/* ── Where a pick opens: three choices ── */
.hb-open-mode {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 28px;
  padding: 0 6px 0 10px;
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
}
.hb-open-caption {
  flex: 1;
  white-space: nowrap;
}
.hb-open-choice {
  height: 22px;
  padding: 0 7px;
  border-radius: 3px;
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.hb-open-choice:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.hb-open-choice.on {
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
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
