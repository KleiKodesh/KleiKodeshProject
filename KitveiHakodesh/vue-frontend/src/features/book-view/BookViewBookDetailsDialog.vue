<script setup lang="ts">
/**
 * The book's details: what the library records ABOUT it (authors, category, publication place
 * and date, licence, source...). Reads them and hands them, as labelled rows, to the shared
 * DetailsDialog. Mounted only once someone opens it, so most readers never pay for the query.
 * Only rows that have a value are listed.
 */
import { ref, computed, watch } from 'vue'
import { getBookMetadata } from '@/webview-host/seforimApi'
import { getDbPathInfo } from '@/webview-host/bridge'
import type { BookMetadataRow } from '@/webview-host/queries.types'
import DetailsDialog, { type DetailsRow } from '@/components/DetailsDialog.vue'
import { buildBookDetailsRows } from './bookDetailsRows'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = defineProps<{ bookId: number | undefined }>()
const emit = defineEmits<{ close: [] }>()

// -- Data --

const metadata = ref<BookMetadataRow | null>(null)
const isLoading = ref(false)
const loadFailed = ref(false)

async function loadMetadata() {
  const bookId = props.bookId
  if (bookId == null) return
  isLoading.value = true
  loadFailed.value = false
  try {
    const result = await getBookMetadata(bookId)
    // The book changed while this was in flight - its answer belongs to no one now.
    if (props.bookId !== bookId) return
    metadata.value = result ?? null
  } catch {
    if (props.bookId === bookId) loadFailed.value = true
  } finally {
    if (props.bookId === bookId) isLoading.value = false
  }
}

watch(
  () => props.bookId,
  () => {
    metadata.value = null
    void loadMetadata()
  },
  { immediate: true },
)

/** On Zayit's DB (under its `io.github.kdroidfilter.seforimapp` folder) the description row is hidden. */
const isZayitDb = ref(false)
void getDbPathInfo().then((info) => {
  isZayitDb.value = /seforimapp/i.test(info?.path ?? '')
})

// -- Rows --

const rows = computed<DetailsRow[]>(() => buildBookDetailsRows(metadata.value, t, isZayitDb.value))

const message = computed(() => {
  if (loadFailed.value) return t('bookView.bookInfo.loadFailed')
  if (!isLoading.value && rows.value.length === 0) return t('bookView.bookInfo.empty')
  return undefined
})
</script>

<template>
  <DetailsDialog
    :title="t('bookView.bookInfo.title')"
    :sections="[{ rows }]"
    :loading="isLoading"
    :message="message"
    @close="emit('close')"
  />
</template>
