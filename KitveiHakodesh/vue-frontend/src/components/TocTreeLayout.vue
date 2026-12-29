<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { IconArrowCounterclockwise20Regular } from '@iconify-prerendered/vue-fluent'
import MessageBanner from './MessageBanner.vue'
import SidePanelSearchBar from './SidePanelSearchBar.vue'

/**
 * The table-of-contents panel's frame: the side panels' search bar (SidePanelSearchBar) on top, the
 * tree(s) in the default slot under it (type="search": its own clear X), and the loading / error states. The book view's TOC and
 * the FastDocView outline both use it, so they look the same by construction. `query` is the
 * search box's model; its keydowns go to the page (`searchKeydown`), whose tree moves a highlight while the
 * box keeps the focus; Tab asks the page to focus the list (`focusList`).
 */
const props = withDefaults(defineProps<{ loading?: boolean; error?: string | null; dir?: 'rtl' | 'ltr'; resettable?: boolean; keepFocus?: boolean }>(), { dir: 'rtl' })
const query = defineModel<string>('query', { default: '' })
// `reset` (only with `resettable`): the reset button in the search box - collapse the tree(s).
const emit = defineEmits<{ searchKeydown: [event: KeyboardEvent]; focusList: []; reset: [] }>()

const searchRef = ref<HTMLInputElement | null>(null)
// The panel mounts fresh each time it opens (v-if), so onMounted focuses the box; the watcher
// covers a TOC whose data arrives after mount. `keepFocus`: the panel was restored, not opened by the reader, and the
// focus belongs elsewhere (a search result just opened).
onMounted(() => {
  if (!props.loading && !props.keepFocus) nextTick(() => searchRef.value?.focus({ preventScroll: true }))
})
watch(
  () => props.loading,
  (busy) => {
    if (!busy && !props.keepFocus) nextTick(() => searchRef.value?.focus({ preventScroll: true }))
  },
)
</script>

<template>
  <div :dir="dir" class="toc-tree">
    <div v-if="loading" class="toc-state ui-chrome">{{ $t('bookView.loading') }}</div>
    <div v-else-if="error" class="toc-state ui-chrome">
      <MessageBanner :message="error" :dismissible="false" />
    </div>
    <template v-else>
      <SidePanelSearchBar class="toc-search">
        <input
          ref="searchRef"
          v-model="query"
          type="search"
          class="search-input"
          :placeholder="$t('components.searchPlaceholder')"
          @keydown="emit('searchKeydown', $event)"
          @keydown.tab.prevent="emit('focusList')"
        />
        <template v-if="$slots.actions || resettable" #right>
          <!-- Extra buttons in the search pill (e.g. the PDF outline's add button): class="pill-btn". -->
          <slot name="actions" />
          <button
            v-if="resettable"
            type="button"
            class="pill-btn"
            :title="$t('components.resetTree')"
            :aria-label="$t('components.resetTree')"
            @click="emit('reset')"
          >
            <IconArrowCounterclockwise20Regular />
          </button>
        </template>
      </SidePanelSearchBar>
      <slot />
    </template>
  </div>
</template>

<style scoped>
.toc-tree {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.search-input {
  flex: 1;
  width: 0;
  min-width: 0;
}

.toc-state {
  padding: 32px 16px;
  text-align: center;
  font-size: 14px;
  color: var(--text-secondary);
}
</style>
