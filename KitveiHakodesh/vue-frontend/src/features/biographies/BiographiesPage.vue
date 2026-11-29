<script setup lang="ts">
/**
 * Biographies widget ("Toldot Gedolei Yisrael", Biographies.db): search by name or another
 * name, filter by era, read the cards. The list is windowed (useBiographyCards).
 *
 * LICENSE: the biographies are by abaye, AGPL-3.0 with an attribution term - the credit
 * line (`info.attribution`) must stay visible under the list, and the sources' credits are
 * one click away (the rights dialog). Do not hide or shorten either.
 */
import { computed, ref, shallowRef, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { WindowedScroller } from 'vue-windowed-scroller'
import { IconSearch20Regular, IconInfo16Regular, IconArrowRight16Regular } from '@iconify-prerendered/vue-fluent'
import SearchPageLayout from '@/components/SearchPageLayout.vue'
import TopSearchBar from '@/components/TopSearchBar.vue'
import FilterPills, { type FilterPillItem } from '@/components/FilterPills.vue'
import DetailsDialog, { type DetailsSection } from '@/components/DetailsDialog.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import BiographyCardView from './BiographyCardView.vue'
import { useBiographyCards } from './useBiographyCards'
import {
  getBiographiesInfo, getBiographyCards, type BiographiesInfo, type BiographyCard, type BiographyPerson,
} from '@/webview-host/biographiesApi'

const { t } = useI18n()

const info = shallowRef<BiographiesInfo | null>(null)
const infoFailed = ref(false)
const query = ref('')
const selectedEras = ref<string[]>([])
const eraId = computed(() => (selectedEras.value.length ? Number(selectedEras.value[selectedEras.value.length - 1]) : null))
const list = useBiographyCards(query, eraId)

const eraPills = computed<FilterPillItem[]>(() =>
  (info.value?.eras ?? []).map((era) => ({ key: String(era.id), label: era.label, title: `${era.count}` })))

/** One era at a time: a new pick replaces the old one. */
function onErasChanged(keys: string[]) {
  selectedEras.value = keys.length > 1 ? [keys[keys.length - 1]!] : keys
}

// A linked teacher, student or relative opens on its own, with a way back to the list.
const openedCard = shallowRef<BiographyCard | null>(null)
async function openPerson(person: BiographyPerson) {
  if (!person.ref) return
  try {
    openedCard.value = (await getBiographyCards([person.ref]))[0] ?? null
  } catch (err) {
    console.error('[biographies] open person failed:', err)
  }
}

const showRights = ref(false)
const rightsSections = computed<DetailsSection[]>(() => {
  const i = info.value
  if (!i) return []
  return [
    {
      title: t('biographies.rights.project'),
      rows: [
        { label: t('biographies.rights.author'), value: i.attribution },
        { label: t('biographies.rights.license'), value: i.license },
        { label: t('biographies.rights.version'), value: [i.release, i.built].filter(Boolean).join(' · ') },
        { label: t('biographies.rights.notice'), value: i.notice },
      ].filter((row) => row.value),
    },
    {
      title: t('biographies.rights.sources'),
      rows: i.credits.map((c) => ({
        label: c.name,
        value: [c.attribution, c.author, c.publisher, c.license].filter(Boolean).join('\n'),
        links: [c.site, c.authorSite, c.licenseUrl].filter((u): u is string => !!u).map((href) => ({ text: href, href })),
      })),
    },
  ]
})

onMounted(async () => {
  try {
    info.value = await getBiographiesInfo()
  } catch (err) {
    console.error('[biographies] info failed:', err)
    infoFailed.value = true
  }
})

const unavailable = computed(() => infoFailed.value || (info.value !== null && !info.value.available))
</script>

<template>
  <SearchPageLayout class="bio-page">
    <template #bar>
      <TopSearchBar>
        <template #left><IconSearch20Regular class="search-icon" /></template>
        <input
          v-model="query"
          type="search"
          class="search-input"
          :placeholder="t('biographies.searchPlaceholder')"
          @input="openedCard = null"
        />
      </TopSearchBar>
    </template>

    <div v-if="unavailable" class="state">{{ t('biographies.unavailable') }}</div>

    <template v-else>
      <div v-if="eraPills.length && !openedCard" class="bio-filters">
        <FilterPills :model-value="selectedEras" :items="eraPills" :all-label="t('biographies.allEras')" @update:model-value="onErasChanged" />
      </div>

      <div v-if="openedCard" class="bio-opened">
        <button type="button" class="back" @click="openedCard = null">
          <IconArrowRight16Regular /> {{ t('biographies.backToList') }}
        </button>
        <BiographyCardView :key="openedCard.id" :card="openedCard" @open-person="openPerson" />
      </div>

      <template v-else>
        <div class="bio-count">{{ t('biographies.count', { count: list.count.value }) }}</div>
        <div class="bio-list">
          <LoadingAnimation v-if="list.searching.value && !list.count.value" />
          <div v-else-if="list.failed.value" class="state">{{ t('biographies.searchFailed') }}</div>
          <div v-else-if="!list.count.value" class="state">{{ t('biographies.noResults') }}</div>
          <WindowedScroller
            v-else
            :key="list.generation.value"
            :count="list.count.value"
            :ensure-rows="list.ensureRows"
            thin
          >
            <template #row="{ index }">
              <BiographyCardView
                v-if="list.cardAt(index)"
                :key="list.cardAt(index)!.id"
                :card="list.cardAt(index)!"
                @open-person="openPerson"
              />
            </template>
          </WindowedScroller>
        </div>
      </template>

      <!-- Required by the license of the biographies: always visible. -->
      <footer v-if="info?.attribution" class="bio-credit">
        <span>{{ info.attribution }} · {{ t('biographies.projectName') }}</span>
        <button type="button" class="link" @click="showRights = true">
          <IconInfo16Regular /> {{ t('biographies.rights.open') }}
        </button>
      </footer>
    </template>

    <DetailsDialog v-if="showRights" :title="t('biographies.rights.title')" :sections="rightsSections" @close="showRights = false" />
  </SearchPageLayout>
</template>

<style scoped>
.search-icon { color: var(--text-secondary); }
/* Fill, border, colors and the search-cancel button come from the global `.search-inner input` rule. */
.search-input { flex: 1; }
.bio-filters { padding: 8px var(--page-gutter, 16px) 0; }
.bio-count {
  padding: 6px var(--page-gutter, 16px);
  font-size: 0.85em;
  color: var(--text-secondary);
}
.bio-list {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.bio-list > :deep(.windowed-scroller) { height: 100%; }
.bio-opened {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding-top: 8px;
}
.back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin: 0 var(--page-gutter, 16px) 8px;
  padding: 2px 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--accent-color);
  cursor: pointer;
}
.state {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 24px;
  color: var(--text-secondary);
  text-align: center;
}
.bio-credit {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px 12px;
  padding: 6px var(--page-gutter, 16px);
  border-top: 1px solid var(--border-color);
  font-size: 0.85em;
  color: var(--text-secondary);
}
.link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--accent-color);
  text-decoration: underline;
  cursor: pointer;
}
</style>
