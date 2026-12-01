<script setup lang="ts">
import { computed } from 'vue'
import {
  IconArrowDownload20Regular,
  IconFolderOpen20Regular,
  IconCheckmarkCircle16Filled,
} from '@iconify-prerendered/vue-fluent'
import IconHebrewBooks from '@/components/IconHebrewBooks.vue'
import { useI18n } from 'vue-i18n'
import type { HebrewBook } from './hebrewBooksCatalog'
import { wantsNewTab, withNewTabHint } from '@/composables/useOpenInNewTab'

const props = defineProps<{
  book: HebrewBook
  focused?: boolean
  hasLocalFile?: boolean
  downloading?: boolean
  /** Details only, no download / folder buttons (the book view's add-from-HebrewBooks window). */
  hideActions?: boolean
}>()
const emit = defineEmits<{
  'book-clicked': [book: HebrewBook, openInNewTab: boolean]
  'download-clicked': [book: HebrewBook]
  'reveal-clicked': [book: HebrewBook]
}>()

const { t } = useI18n()

const tags = computed(() =>
  (props.book.categories || '')
    .split(';')
    .map((t: string) => t.trim())
    .filter(Boolean),
)

/** Categories, pages, year, place: ONE quiet line, dot-separated (the author sits beside the title). */
const infoParts = computed(() =>
  [
    ...tags.value,
    props.book.pages ? t('hebrewBooks.item.pages', { n: props.book.pages }) : '',
    props.book.printingYear,
    props.book.printingPlace,
  ]
    .map((v) => (v == null ? '' : String(v).trim()))
    .filter(Boolean),
)

const tooltip = computed(() => {
  const lines: string[] = []
  if (props.book.title) lines.push(props.book.title)
  if (props.book.author) lines.push(props.book.author)
  if (tags.value.length) lines.push(tags.value.join(' • '))
  if (props.book.pages) lines.push(`📄 ${props.book.pages}`)
  if (props.book.printingYear) lines.push(`📅 ${props.book.printingYear}`)
  if (props.book.printingPlace) lines.push(`📍 ${props.book.printingPlace}`)
  return withNewTabHint(lines.join('\n'))
})
</script>

<template>
  <div dir="rtl" class="row" data-nav-item :title="tooltip">
    <div
      class="item"
      :class="{ 'is-focused': focused, 'is-downloading': downloading }"
      @click="emit('book-clicked', book, wantsNewTab($event))"
      @auxclick.middle="emit('book-clicked', book, wantsNewTab($event))"
    >
      <div class="spine" :class="{ 'is-saved': hasLocalFile }" aria-hidden="true">
        <IconHebrewBooks class="spine-letter" />
        <IconCheckmarkCircle16Filled v-if="hasLocalFile" class="spine-check" />
      </div>

      <div class="body">
        <div class="title-line">
          <span class="title">{{ book.title }}</span>
          <span v-if="book.author" class="author">{{ book.author }}</span>
        </div>
        <div v-if="infoParts.length" class="details">
          <template v-for="(part, i) in infoParts" :key="i">
            <span v-if="i" class="dot" aria-hidden="true">·</span>
            <span class="detail">{{ part }}</span>
          </template>
        </div>
      </div>

      <div v-if="!hideActions" class="actions" :class="{ 'is-busy': downloading }">
        <button
          v-if="hasLocalFile"
          class="act reveal-btn"
          :title="$t('hebrewBooks.item.openInExplorer', { title: book.title })"
          tabindex="-1"
          @click.stop="emit('reveal-clicked', book)"
        >
          <IconFolderOpen20Regular />
        </button>
        <button
          v-if="!hasLocalFile"
          class="act"
          :title="$t('hebrewBooks.item.download', { title: book.title })"
          tabindex="-1"
          :disabled="downloading"
          :aria-busy="downloading"
          @click.stop="emit('download-clicked', book)"
        >
          <span v-if="downloading" class="download-spinner" />
          <IconArrowDownload20Regular v-else />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The scroller measures this element; the inset around the card is part of the row. */
.row {
  /* Start side aligned with the search field; end side keeps a small gap from the scrollbar. */
  padding-inline: var(--page-gutter, 12px) 6px;
}
.item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.12s ease;
}
.item:hover {
  background: var(--hover-bg);
}
.item:active {
  background: color-mix(in srgb, var(--text-primary) 12%, transparent);
}
/* Keyboard highlight: neutral grey fill plus the accent bar on the side edge. */
.item.is-focused {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.item.is-focused::before {
  content: '';
  position: absolute;
  inset-block: 6px;
  inset-inline-start: 0;
  width: 3px;
  border-radius: 3px;
  background: var(--accent-color);
}

/* ── Spine: a small book cover with the title's first letter ── */
.spine {
  position: relative;
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
}
/* The sidebar's HebrewBooks colour (documentIcons hbooks). */
.spine-letter {
  font-size: 22px;
  color: #D35230;
}
.spine-check {
  position: absolute;
  inset-block-end: -5px;
  inset-inline-start: -5px;
  color: var(--status-success, #2e9d5b);
  background: var(--bg-primary);
  border-radius: 50%;
}

/* ── Text ── */
.body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0;
}
.title-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.title {
  flex-shrink: 0;
  max-width: 100%;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.author {
  flex-shrink: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* Categories, pages, year, place: one dot-separated line; the tail is cut off when too long. */
.details {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  font-size: 11px;
  line-height: 1.35;
  color: var(--text-secondary);
}
.detail {
  white-space: nowrap;
  flex-shrink: 0;
}
.dot {
  opacity: 0.5;
  flex-shrink: 0;
}

/* ── Actions: appear on hover / highlight; stay while downloading ── */
.actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.item:hover .actions,
.item.is-focused .actions,
.actions.is-busy {
  opacity: 1;
}
.act {
  width: 26px;
  height: 26px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  color: var(--text-secondary);
}
.act:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.reveal-btn:hover {
  color: var(--accent-color);
}

/* Same ring as the book-view toolbar's export-to-Word button. */
.download-spinner {
  display: inline-block;
  width: 16px;
  height: 16px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: download-spin 0.8s linear infinite;
}
@keyframes download-spin {
  to { transform: rotate(360deg); }
}
</style>
