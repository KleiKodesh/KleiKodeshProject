<script setup lang="ts">
/**
 * Grade buttons under a semantic hit (Pardes's three: exactly this 3, relevant 2, not relevant 0). Clicking the
 * given grade again takes it back. Grades are kept by Core and sent only with the user's consent.
 */
import { useI18n } from 'vue-i18n'
import { semanticGrade } from '@/webview-host/semanticApi'

const props = defineProps<{ query: string, lineId: number, bookId: number, rank: number, grade: number | undefined }>()
const emit = defineEmits<{ graded: [grade: number | undefined] }>()
const { t } = useI18n()

const GRADES: { value: number, key: string }[] = [
  { value: 3, key: 'exact' }, { value: 2, key: 'relevant' }, { value: 0, key: 'notRelevant' },
]

async function give(value: number) {
  const again = props.grade === value
  await semanticGrade(props.query, props.lineId, props.bookId, again ? -1 : value, props.rank)
  emit('graded', again ? undefined : value)
}
</script>

<template>
  <span class="grades" @click.stop>
    <button
      v-for="g in GRADES" :key="g.value" class="grade" :class="{ on: grade === g.value }"
      @click.stop="give(g.value)"
    >{{ t(`fullTextSearch.semantic.grade.${g.key}`) }}</button>
  </span>
</template>

<style scoped>
.grades { display: inline-flex; gap: 4px; margin-inline-start: 8px; }
.grade { font-size: 11px; padding: 1px 6px; border: 1px solid var(--border-color); border-radius: 10px;
  background: transparent; color: var(--text-secondary); cursor: pointer; }
.grade.on { background: var(--accent-color); color: var(--text-on-accent, #fff); border-color: var(--accent-color); }
</style>
