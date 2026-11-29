<script setup lang="ts">
/**
 * One biography card: name, era and generation, birth and death, other names and the
 * summary; "show more" reads the rest (places, roles, teachers, students, family, works,
 * sources) from the service, and the library's books by the person (Core BiographyBookLinks).
 * A linked person opens their own card (`openPerson`); a book opens in the pane.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconCopy20Regular, IconChevronDown16Regular, IconChevronUp16Regular } from '@iconify-prerendered/vue-fluent'
import {
  getBiographyDetails, getBiographyBooks, type BiographyCard, type BiographyDetails, type BiographyLifeEvent, type BiographyPerson,
} from '@/webview-host/biographiesApi'
import { openUrlInSystemBrowser } from '@/webview-host/bridge'
import { copyTextToClipboard } from '@/utils/clipboard'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { requestBookTitles, bookTitle } from '@/stores/bookSummaries'

const props = defineProps<{ card: BiographyCard }>()
const emit = defineEmits<{ openPerson: [id: number] }>()
const paneNavigation = usePaneNavigation()

/** Books shown before "show all". */
const BOOKS_SHOWN = 12
const books = ref<number[]>([])
const showAllBooks = ref(false)
const shownBooks = computed(() => (showAllBooks.value ? books.value : books.value.slice(0, BOOKS_SHOWN)))

function toggleAllBooks() {
  showAllBooks.value = !showAllBooks.value
  if (showAllBooks.value) void requestBookTitles(books.value)
}

function openBook(bookId: number) {
  paneNavigation.openTab({ title: bookTitle(bookId), route: '/book-view', bookId })
}

const { t } = useI18n()
const expanded = ref(false)
const details = ref<BiographyDetails | null>(null)
const loadingDetails = ref(false)
const copied = ref(false)

const fullName = computed(() => (props.card.honorific ? `${props.card.name} ${props.card.honorific}` : props.card.name))

/** "ד'תתצ"ח (1138), קורדובה" - only the parts that exist. */
function lifeText(event: BiographyLifeEvent | null): string {
  if (!event) return ''
  const date = [event.hebrew, event.gregorian ? `(${event.gregorian})` : null].filter(Boolean).join(' ')
  return [date, event.place].filter(Boolean).join(', ')
}

function personText(person: BiographyPerson): string {
  return person.relation ? `${person.relation}: ${person.name}` : person.name
}

const lifeRows = computed(() => [
  { label: t('biographies.born'), value: lifeText(props.card.born) },
  { label: t('biographies.died'), value: lifeText(props.card.died) },
].filter((row) => row.value))

const detailRows = computed(() => {
  const d = details.value
  if (!d) return []
  return [
    { label: t('biographies.places'), value: d.region.join(', ') },
    { label: t('biographies.buried'), value: d.buried ?? '' },
    { label: t('biographies.roles'), value: d.roles.join(' · ') },
    { label: t('biographies.mentionedIn'), value: d.mentionedIn ?? '' },
  ].filter((row) => row.value)
})

const peopleGroups = computed(() => {
  const d = details.value
  if (!d) return []
  return [
    { label: t('biographies.teachers'), people: d.teachers },
    { label: t('biographies.students'), people: d.students },
    { label: t('biographies.family'), people: d.family },
  ].filter((group) => group.people.length)
})

async function toggle() {
  expanded.value = !expanded.value
  if (!expanded.value || details.value || loadingDetails.value) return
  loadingDetails.value = true
  try {
    const [read, bookIds] = await Promise.all([getBiographyDetails(props.card.id), getBiographyBooks(props.card.id)])
    await requestBookTitles(bookIds.slice(0, BOOKS_SHOWN))
    details.value = read
    books.value = bookIds
  } catch (err) {
    console.error('[biographies] details failed:', err)
  } finally {
    loadingDetails.value = false
  }
}

/** The whole card as plain text, the details included when they were read. */
function cardText(): string {
  const lines = [fullName.value, [props.card.era, props.card.generation].filter(Boolean).join(' · ')]
  if (props.card.knownAs.length) lines.push(`${t('biographies.knownAs')}: ${props.card.knownAs.join(' · ')}`)
  for (const row of lifeRows.value) lines.push(`${row.label}: ${row.value}`)
  if (props.card.summary) lines.push(props.card.summary)
  for (const row of detailRows.value) lines.push(`${row.label}: ${row.value}`)
  for (const group of peopleGroups.value) lines.push(`${group.label}: ${group.people.map(personText).join(' · ')}`)
  const d = details.value
  if (d?.works.length) lines.push(`${t('biographies.works')}: ${d.works.map((w) => (w.description ? `${w.title} - ${w.description}` : w.title)).join(' · ')}`)
  if (d?.remember) lines.push(d.remember)
  return lines.filter(Boolean).join('\n')
}

async function copyCard() {
  copied.value = await copyTextToClipboard(cardText())
  if (copied.value) setTimeout(() => { copied.value = false }, 1500)
}
</script>

<template>
  <article class="bio-card">
    <header class="bio-head">
      <!-- The era and generation sit on the name's line; they wrap under it only when it is full. -->
      <div class="bio-title">
        <h3 class="bio-name">{{ fullName }}</h3>
        <span class="badge">{{ card.era }}</span>
        <span v-if="card.generation" class="badge">{{ card.generation }}</span>
      </div>
      <button type="button" class="icon-button" :title="copied ? t('biographies.copied') : t('biographies.copy')" @click="copyCard">
        <IconCopy20Regular />
      </button>
    </header>

    <p v-if="card.knownAs.length" class="bio-line muted">{{ t('biographies.knownAs') }}: {{ card.knownAs.join(' · ') }}</p>
    <p v-for="row in lifeRows" :key="row.label" class="bio-line">
      <span class="label">{{ row.label }}:</span> {{ row.value }}
    </p>
    <p v-if="card.summary" class="bio-summary">{{ card.summary }}</p>

    <div v-if="expanded" class="bio-more">
      <p v-if="loadingDetails" class="muted">{{ t('biographies.loading') }}</p>
      <template v-else-if="details">
        <p v-for="row in detailRows" :key="row.label" class="bio-line">
          <span class="label">{{ row.label }}:</span> {{ row.value }}
        </p>
        <div v-for="group in peopleGroups" :key="group.label" class="bio-section">
          <h4>{{ group.label }}</h4>
          <ul class="people">
            <li v-for="(person, i) in group.people" :key="i">
              <button v-if="person.ref" type="button" class="link" @click="emit('openPerson', person.ref)">{{ personText(person) }}</button>
              <span v-else>{{ personText(person) }}</span>
            </li>
          </ul>
        </div>
        <div v-if="details.works.length" class="bio-section">
          <h4>{{ t('biographies.works') }}</h4>
          <ul>
            <li v-for="(work, i) in details.works" :key="i">
              <span class="work-title">{{ work.title }}</span><template v-if="work.description"> - {{ work.description }}</template>
            </li>
          </ul>
        </div>
        <div v-if="books.length" class="bio-section">
          <h4>{{ t('biographies.booksInLibrary', { count: books.length }) }}</h4>
          <ul class="people">
            <li v-for="bookId in shownBooks" :key="bookId">
              <button type="button" class="link" @click="openBook(bookId)">{{ bookTitle(bookId) }}</button>
            </li>
          </ul>
          <button v-if="books.length > BOOKS_SHOWN" type="button" class="link small" @click="toggleAllBooks">
            {{ showAllBooks ? t('biographies.showFewerBooks') : t('biographies.showAllBooks', { count: books.length }) }}
          </button>
        </div>
        <p v-if="details.remember" class="bio-remember">{{ details.remember }}</p>
        <div v-if="details.sources.length" class="bio-section">
          <h4>{{ t('biographies.sources') }}</h4>
          <ul>
            <li v-for="(source, i) in details.sources" :key="i">
              <button type="button" class="link" :title="source.url" @click="openUrlInSystemBrowser(source.url)">
                {{ source.credit }}<template v-if="source.title">: {{ source.title }}</template>
              </button>
            </li>
          </ul>
        </div>
      </template>
    </div>

    <button type="button" class="more-toggle" @click="toggle">
      {{ expanded ? t('biographies.showLess') : t('biographies.showMore') }}
      <IconChevronUp16Regular v-if="expanded" />
      <IconChevronDown16Regular v-else />
    </button>
  </article>
</template>

<style scoped>
.bio-card {
  margin: 0 var(--page-gutter, 16px) 10px;
  padding: 12px 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
}
.bio-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.bio-name {
  margin: 0;
  font-size: 1.15em;
  font-weight: 600;
  color: var(--text-primary);
}
.icon-button {
  flex: none;
  display: inline-flex;
  padding: 4px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.icon-button:hover { background: var(--hover-bg); }
.bio-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
  margin-bottom: 6px;
}
.badge {
  padding: 1px 8px;
  border-radius: 10px;
  font-size: 0.85em;
  background: var(--hover-bg);
  color: var(--text-secondary);
}
.bio-line,
.bio-summary,
.bio-remember {
  margin: 4px 0;
  line-height: 1.5;
  color: var(--text-primary);
}
.label { color: var(--text-secondary); }
.muted { color: var(--text-secondary); }
.bio-remember { font-style: italic; }
.bio-section h4 {
  margin: 10px 0 4px;
  font-size: 0.95em;
  color: var(--text-secondary);
}
.bio-section ul {
  margin: 0;
  padding-inline-start: 18px;
  line-height: 1.5;
}
.people {
  list-style: none;
  padding-inline-start: 0 !important;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
}
.work-title { font-weight: 600; }
.link {
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--accent-color);
  text-align: start;
  cursor: pointer;
}
.link:hover { text-decoration: underline; }
.link.small { margin-top: 4px; font-size: 0.9em; }
.more-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  padding: 2px 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--accent-color);
  cursor: pointer;
}
</style>
