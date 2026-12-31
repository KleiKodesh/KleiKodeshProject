import { t } from '@/i18n'
import type { IndexingState } from './useFullTextSearchIndexingStatus'

/** The chunk keys search by meaning waits for: how far their build is; nulls = not known (yet). */
export interface SemanticBuildProgress {
  percentage: number | null
  etaSeconds: number | null
}

export function timeLeftText(seconds: number): string {
  if (seconds < 60) return t('fullTextSearch.indexStage.etaUnderMinute')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return t('fullTextSearch.indexStage.etaMinutes', { n: minutes }, minutes)
  const time = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`
  return t('fullTextSearch.indexStage.etaHours', { time })
}

/** What the index a search waits for is doing now. The full-text index's percent and time left are on its progress bar
 *  (FullTextSearchIndexingOverlay); the build of search by meaning has no bar, so its own are the details here. */
export function indexActivityText(state: IndexingState, semantic: SemanticBuildProgress | null): { message: string; details?: string } {
  if (!semantic) return { message: t(`fullTextSearch.indexStage.${state.stage || 'checking'}`) }
  const message = t('fullTextSearch.indexStage.semanticKeys')
  if (semantic.percentage === null) return { message }
  const left = semantic.etaSeconds === null ? t('fullTextSearch.indexStage.etaMeasuring') : timeLeftText(semantic.etaSeconds)
  return { message, details: `${Math.floor(semantic.percentage)}% · ${left}` }
}
