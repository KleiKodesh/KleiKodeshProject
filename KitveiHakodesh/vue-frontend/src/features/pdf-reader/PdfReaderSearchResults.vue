<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import SideBarSearchResults from '@/components/sideBar/SideBarSearchResults.vue'
import type { PdfSearchHit, PdfSearchSnippet } from './usePdfSearchResults'

/**
 * The PDF side panel's search tab: the readers' shared search results (SideBarSearchResults) fed
 * the PDF's hits - one row per match of the toolbar's current search, its page and the text
 * around it with the match marked; a click shows that match and makes it the current one.
 */
const props = defineProps<{
  hits: PdfSearchHit[]
  searching: boolean
  hasQuery: boolean
  /** The current match, 1-based in document order (0: none) - the same order as `hits`. */
  currentMatch: number
  snippetOf: (hit: PdfSearchHit) => PdfSearchSnippet | null
  /** A page's label for display (page labels when the document has them). */
  labelOf?: (n: number) => string
  /** The search text - the same one as the toolbar's search bar. */
  query: string
}>()
const emit = defineEmits<{ select: [hit: PdfSearchHit]; queryChange: [query: string]; next: [previous: boolean] }>()
const { t } = useI18n()

const keyOf = (index: number) => {
  const hit = props.hits[index]
  return hit ? `${hit.pageIndex}:${hit.matchIndex}` : ''
}
const locationOf = (index: number) => {
  const hit = props.hits[index]
  return hit ? t('pdfReader.panel.page', { n: props.labelOf?.(hit.pageIndex + 1) ?? hit.pageIndex + 1 }) : ''
}
const snippetAt = (index: number) => {
  const hit = props.hits[index]
  return hit ? props.snippetOf(hit) : null
}
function onSelect(index: number) {
  const hit = props.hits[index]
  if (hit) emit('select', hit)
}
</script>

<template>
  <SideBarSearchResults
    :count="hits.length"
    :searching="searching"
    :has-query="hasQuery"
    :current-index="currentMatch - 1"
    :key-of="keyOf"
    :location-of="locationOf"
    :snippet-of="snippetAt"
    :rows-version="hits"
    :query="query"
    :placeholder="$t('pdfReader.panel.searchPlaceholder')"
    :hint="$t('pdfReader.panel.searchHint')"
    @select="onSelect"
    @query-change="emit('queryChange', $event)"
    @next="emit('next', $event)"
  />
</template>
