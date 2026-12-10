<script setup lang="ts">
/**
 * "Add from HebrewBooks" window of the book view's scanned-editions dropdown: the same
 * catalog search the HebrewBooks page runs (searchHbCatalog), shown with that page's own row
 * (HebrewBooksListItem, details only). Picking a result emits it - the caller saves it as a user item of
 * this book. Starts searching the book's title.
 */
import { ref, onMounted, nextTick } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { searchHbCatalog, type HebrewBook } from '@/features/hebrewbooks/hebrewBooksCatalog'
import HebrewBooksListItem from '@/features/hebrewbooks/HebrewBooksListItem.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import DialogShell from '@/components/DialogShell.vue'

const props = defineProps<{ initialTerm: string }>()
const emit = defineEmits<{ pick: [book: HebrewBook]; close: [] }>()

const settings = useSettingsStore()
const term = ref(props.initialTerm)
const results = ref<HebrewBook[]>([])
const isSearching = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)

// A later search supersedes an earlier one still running.
let generation = 0
const runSearch = useDebounceFn(async (value: string) => {
  const mine = ++generation
  if (!value.trim()) {
    results.value = []
    isSearching.value = false
    return
  }
  isSearching.value = true
  const books = await searchHbCatalog(value, settings.hebrewBooksLocalFolder || undefined)
  if (mine !== generation) return
  isSearching.value = false
  if (books === null) return
  results.value = books
}, 200)

function onInput() {
  runSearch(term.value)
}

onMounted(async () => {
  runSearch(term.value)
  await nextTick()
  inputRef.value?.select()
})
</script>

<template>
  <DialogShell width="min(560px, calc(100vw - 32px))" :aria-label="$t('bookView.hebrewBooks.addFromHebrewBooks')" @close="emit('close')">
    <template #title><p class="dlg-title">{{ $t('bookView.hebrewBooks.addFromHebrewBooks') }}</p></template>
        <input
          ref="inputRef"
          v-model="term"
          type="search"
          class="hb-add-input"
          :placeholder="$t('bookView.hebrewBooks.searchPlaceholder')"
          @input="onInput"
        />
        <div class="hb-add-results">
          <HebrewBooksListItem
            v-for="book in results"
            :key="book.id"
            :book="book"
            hide-actions
            @book-clicked="emit('pick', book)"
          />
          <p v-if="!isSearching && term.trim() && !results.length" class="hb-add-empty">
            {{ $t('bookView.hebrewBooks.noResults') }}
          </p>
        </div>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('close')">{{ $t('components.cancel') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.hb-add-input {
  height: 30px;
  padding: 0 8px;
  font-size: 13px;
  color: var(--text-primary);
  background: var(--control-bg);
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
.hb-add-results {
  flex: 1 1 auto;
  min-height: 120px;
  overflow-y: auto;
  scrollbar-width: thin;
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
.hb-add-empty {
  margin: 0;
  padding: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
