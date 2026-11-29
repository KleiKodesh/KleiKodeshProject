<script setup lang="ts">
/**
 * One bibliography card: a library book's title, authors, catalog path and where and when it
 * was printed. "Open" opens the book in a new tab (as the dictionary widget does), never in
 * place of the widget; "about the author" looks up the author's
 * biography (Core BiographyBookLinks) and opens it (`openPerson`), or says none was found.
 */
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconBookOpen20Regular, IconPersonNote20Regular } from '@iconify-prerendered/vue-fluent'
import { getBookBiography, type BookPublication } from '@/webview-host/biographiesApi'
import { bookTitle, bookAuthors, bookCategoryPath } from '@/stores/bookSummaries'
import { usePaneNavigation } from '@/composables/usePaneNavigation'

const props = defineProps<{ bookId: number; publication: BookPublication | null | undefined }>()
const emit = defineEmits<{ openPerson: [id: number] }>()

const { t } = useI18n()
const paneNavigation = usePaneNavigation()
const lookingUp = ref(false)
const noAuthorFound = ref(false)

function openBook() {
  paneNavigation.openTab({ title: bookTitle(props.bookId), route: '/book-view', bookId: props.bookId })
}

async function openAuthor() {
  lookingUp.value = true
  try {
    const id = await getBookBiography(props.bookId)
    if (id) emit('openPerson', id)
    else noAuthorFound.value = true
  } catch (err) {
    console.error('[bibliography] author lookup failed:', err)
    noAuthorFound.value = true
  } finally {
    lookingUp.value = false
  }
}
</script>

<template>
  <article class="book-card">
    <h3 class="book-title">{{ bookTitle(bookId) }}</h3>
    <p v-if="bookAuthors(bookId)" class="book-line">
      <span class="label">{{ t('biographies.books.author') }}:</span> {{ bookAuthors(bookId) }}
    </p>
    <p v-if="publication?.places.length" class="book-line">
      <span class="label">{{ t('biographies.books.place') }}:</span> {{ publication.places.join(', ') }}
    </p>
    <p v-if="publication?.dates.length" class="book-line">
      <span class="label">{{ t('biographies.books.year') }}:</span> {{ publication.dates.join(', ') }}
    </p>
    <p v-if="bookCategoryPath(bookId).length" class="book-line muted">{{ bookCategoryPath(bookId).join(' › ') }}</p>

    <div class="book-actions">
      <button type="button" class="action" @click="openBook">
        <IconBookOpen20Regular /> {{ t('biographies.books.open') }}
      </button>
      <button v-if="bookAuthors(bookId) && !noAuthorFound" type="button" class="action" :disabled="lookingUp" @click="openAuthor">
        <IconPersonNote20Regular /> {{ t('biographies.books.aboutAuthor') }}
      </button>
      <span v-if="noAuthorFound" class="muted">{{ t('biographies.books.noAuthorFound') }}</span>
    </div>
  </article>
</template>

<style scoped>
.book-card {
  margin: 0 var(--page-gutter, 16px) 10px;
  padding: 10px 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
}
.book-title {
  margin: 0 0 4px;
  font-size: 1.1em;
  font-weight: 600;
  color: var(--text-primary);
}
.book-line {
  margin: 2px 0;
  line-height: 1.5;
  color: var(--text-primary);
}
.label,
.muted { color: var(--text-secondary); }
.book-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
  margin-top: 6px;
}
.action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--accent-color);
  cursor: pointer;
}
.action:hover:not(:disabled) { text-decoration: underline; }
.action:disabled { opacity: 0.6; cursor: default; }
</style>
