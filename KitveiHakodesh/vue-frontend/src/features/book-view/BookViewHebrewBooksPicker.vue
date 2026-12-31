<script setup lang="ts">
/**
 * The scanned-editions panel of the book toolbar (BookViewHebrewBooksEditionsDropdown): the
 * editions as cards - the reader's own first, Otzaria's tractate, the catalog's suggestions - and
 * the two "add" actions as a footer that stays in view. One card is checked: the edition the toolbar
 * button opens. A click only moves the check. With `opens` (the toolbar's "more" menu, which has no
 * such button) there is no check: a click opens the edition - Ctrl+click in a new tab this once.
 * What a card does lives in useBookEditionsChoices (shared with the button).
 * "Add from HebrewBooks" is asked of the host (`add-hebrew-book`): its search window outlives this panel.
 * The choice at the panel's foot sets where an edition opens.
 */
import {
  IconAdd16Regular,
  IconFolderOpen16Regular,
  IconDelete16Regular,
  IconCheckmarkCircle16Filled,
  IconHardDrive16Regular,
} from '@iconify-prerendered/vue-fluent'
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { hasTabStrip } from '@/webview-host/tabMode'
import { useBookEditionsChoices } from './useBookEditionsChoices'
import type { ScanKey } from '@/stores/userEditionsStore'
import type { HebrewBooksEdition } from '@/webview-host/queries.types'

const props = defineProps<{
  editions: HebrewBooksEdition[]
  talmudPdfPath: string | null
  talmudPdfDownloadable: boolean
  /** A pick opens the edition, and nothing is checked. */
  opens?: boolean
}>()
const emit = defineEmits<{ opened: []; 'add-hebrew-book': []; 'download-talmud': [] }>()

const {
  userEditions,
  visibleEditions,
  detailsFor,
  unavailableReason,
  target,
  scanOf,
  choose,
  isOther,
  removeUserItem,
  addPdfFromComputer,
} = useBookEditionsChoices(props, () => emit('opened'), () => emit('download-talmud'))

function pick(key: ScanKey, event: MouseEvent) {
  if (props.opens) scanOf(key)?.open(isOther(event))
  else choose(key)
}
/** The card with the check: none where a pick opens. */
const checkedKey = computed(() => (props.opens ? undefined : target.value?.key))
const cardRole = computed(() => (props.opens ? undefined : 'radio'))
const ariaChecked = (key: ScanKey) => (props.opens ? undefined : checkedKey.value === key)

const { editionsOpenMode } = storeToRefs(useSettingsStore())
/** Where a pick opens: in single tab mode there is no tab of its own. */
const openModes = computed(() => (['switch', 'split', 'tab'] as const).filter((mode) => mode !== 'tab' || hasTabStrip()))
</script>

<template>
  <div class="hb-picker" dir="rtl">
    <div class="hb-body" :role="opens ? 'group' : 'radiogroup'" :aria-label="$t('bookView.hebrewBooks.title')">
      <template v-if="userEditions.length">
        <div v-for="item in userEditions" :key="item.id" class="hb-card-wrap">
          <button
            class="hb-card"
            :class="{ off: !!unavailableReason(item) }"
            :role="cardRole"
            :aria-checked="ariaChecked(item.id)"
            :aria-disabled="!!unavailableReason(item) || undefined"
            :title="unavailableReason(item) || item.filePath || item.title"
            @click="!unavailableReason(item) && pick(item.id, $event)"
          >
            <span class="hb-title-line">
              <IconCheckmarkCircle16Filled v-if="checkedKey === item.id" class="hb-check" />
              <span class="hb-title">{{ item.title }}</span>
            </span>
            <span v-if="unavailableReason(item)" class="hb-meta">{{ unavailableReason(item) }}</span>
          </button>
          <button class="hb-remove" :title="$t('bookView.hebrewBooks.remove')" :aria-label="$t('bookView.hebrewBooks.remove')" @click.stop="removeUserItem(item)">
            <IconDelete16Regular />
          </button>
        </div>
      </template>

      <button
        v-if="talmudPdfPath || talmudPdfDownloadable"
        class="hb-card talmud"
        :role="cardRole"
        :aria-checked="ariaChecked('talmud')"
        :title="talmudPdfPath ?? undefined"
        @click="pick('talmud', $event)"
      >
        <span class="hb-title-line">
          <IconCheckmarkCircle16Filled v-if="checkedKey === 'talmud'" class="hb-check" />
          <IconHardDrive16Regular v-if="talmudPdfPath" class="hb-on-disk" :title="$t('bookView.hebrewBooks.onDisk')" :aria-label="$t('bookView.hebrewBooks.onDisk')" />
          <span class="hb-title">{{ $t('bookView.hebrewBooks.otzariaTalmud') }}</span>
          <span class="hb-pill best">{{ $t('bookView.hebrewBooks.recommended') }}</span>
        </span>
        <span v-if="!talmudPdfPath" class="hb-meta">{{ $t('bookView.hebrewBooks.talmudNotOnDisk') }}</span>
      </button>

      <template v-if="visibleEditions.length">
        <div v-if="userEditions.length || talmudPdfPath || talmudPdfDownloadable" class="hb-separator" role="separator" />
        <button
          v-for="edition in visibleEditions"
          :key="edition.id"
          class="hb-card"
          :role="cardRole"
          :aria-checked="ariaChecked(`hb:${edition.id}`)"
          :title="edition.title"
          @click="pick(`hb:${edition.id}`, $event)"
        >
          <span class="hb-title-line">
            <IconCheckmarkCircle16Filled v-if="checkedKey === `hb:${edition.id}`" class="hb-check" />
            <IconHardDrive16Regular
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

    <footer class="hb-foot">
      <button class="hb-add" @click.stop="addPdfFromComputer(!!opens)"><IconFolderOpen16Regular />{{ $t('bookView.hebrewBooks.addFileShort') }}</button>
      <button class="hb-add" @click="emit('add-hebrew-book')"><IconAdd16Regular />{{ $t('bookView.hebrewBooks.addHebrewBooksShort') }}</button>
    </footer>
    <div class="hb-open-mode" role="radiogroup" :aria-label="$t('bookView.hebrewBooks.openIn')" :title="$t('bookView.hebrewBooks.openInHint')">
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
.hb-meta {
  font-size: 10px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* The edition the toolbar button opens. */
.hb-check {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  color: var(--status-success, var(--accent-color));
}
/* Already on this computer (user's HebrewBooks folder or the app cache): opens without a download. */
.hb-on-disk {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  color: var(--text-secondary);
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
  flex-shrink: 0;
  height: 28px;
  border-top: 1px solid var(--border-color);
}
.hb-open-choice {
  /* the three fill the line, each by its caption's length */
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 0 7px;
  border-radius: 0;
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.hb-open-choice:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.hb-open-choice.on {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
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
  justify-content: flex-start;
  gap: 5px;
  min-width: 0;
  height: 28px;
  padding: 0 10px;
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
