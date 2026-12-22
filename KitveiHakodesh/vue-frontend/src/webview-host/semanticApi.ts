/**
 * Semantic search (search by meaning) over the service: Core SemanticSearch does the work —
 * Pardes's model embeds the query, the engine searches Pardes's vectors, seforim.db gives the texts.
 * The page only calls these ops and shows what they return.
 */
import { serviceCall, serviceStream } from './serviceClient'
import type { BookSelectionRule, FtsSnippetText } from './seforimApi'
import type { FullTextSearchResult } from '@/features/full-text-search/fullTextSearchTypes'

export interface SemanticPackProgress {
  /** idle, listing, downloading, verifying, unpacking, staged, installed, failed, cancelled, uptodate, none, busyElsewhere */
  phase: string
  done: number
  total: number
  tag: string
  error?: string | null
  /** A failed install from a folder: fullTextSearch.semantic.folder.error.* */
  errorCode?: string | null
  needsRestart: boolean
}

/** The engine's check-only plan of a mirror folder (Otzaria's mirror tool), shown before installing from it. */
export interface SemanticFolderPlan {
  /** '' when the picker was closed */
  mirrorDir: string
  ok: boolean
  upToDate: boolean
  releases: { tag: string, from?: number | null, to: number, bytes: number }[]
  bytes: number
  modelBytes: number
  modelLabel: string
  errorCode?: string | null
  error?: string | null
}

export interface SemanticPackStatus {
  kind: string
  /** library = Pardes's own folders beside seforim.db (used in place); app = our folder; '' = none */
  source: string
  indexDir: string
  modelDir: string
  installed: boolean
  fits: boolean
  packLibrary: string
  dbLibrary: string
  pack: number
  modelId: string
  vectors: number
  bytes: number
  problem?: string | null
  /** Set when the tab words the problem itself (fullTextSearch.semantic.problem.*). */
  problemCode?: string | null
}

export interface SemanticFeedbackState {
  consent: boolean
  publish: boolean
  /** The consent question was answered once. */
  asked: boolean
  grades: number
  unsent: number
  lastSentAt: number
}

export interface SemanticSearchStatus {
  /** otzaria, zayit, pardes, own, other */
  libraryKind: string
  dbPath: string
  pack: SemanticPackStatus
  folder: string
  folderIsDefault: boolean
  freeBytes: number
  availableTag: string
  availableBytes: number
  updateBytes: number
  updateAvailable: boolean
  /** otzariaLibrary | noLibraryRelease | null */
  unsupported?: string | null
  ready: boolean
  /** The pack is this app's to delete (never another app's own copy). */
  canRemove: boolean
  modelAttribution: string
  progress: SemanticPackProgress
  feedback: SemanticFeedbackState
}

export interface SemanticSearchResult {
  ready: boolean
  error?: string | null
  results: FullTextSearchResult[]
  snippetTexts: FtsSnippetText[]
  scores: number[]
  embedMs: number
  searchMs: number
}

export const semanticStatus = () => serviceCall<SemanticSearchStatus>('semanticStatus')
export const semanticCheckUpdates = () => serviceCall<SemanticSearchStatus>('semanticCheckUpdates')
export const semanticInstall = () => serviceCall<SemanticPackProgress>('semanticInstall')
export const semanticCancelInstall = () => serviceCall<SemanticPackProgress>('semanticCancelInstall')
/** Opens the folder picker, then reads the folder's plan; nothing is written. */
export const semanticFolderCheck = () => serviceCall<SemanticFolderPlan>('semanticFolderCheck', { mirrorDir: '' })
/** Installs from the folder whose plan was shown; progress arrives on semanticProgressStream. */
export const semanticFolderInstall = (mirrorDir: string) => serviceCall<SemanticPackProgress>('semanticFolderInstall', { mirrorDir })
/** Deletes the pack to free the disk; it can be downloaded again. */
export const semanticRemove = () => serviceCall<{ freed: number, error: string }>('semanticRemove')

export function semanticSearch(query: string, selection: BookSelectionRule[], atBookIds: number[] | null) {
  return serviceCall<SemanticSearchResult>('semanticSearch', {
    query,
    ...(selection.length ? { selection } : {}),
    ...(atBookIds ? { atBookIds } : {}),
  })
}

/** 3 = exactly this, 2 = relevant, 0 = not relevant, -1 = take the grade back. */
export function semanticGrade(query: string, lineId: number, bookId: number, grade: number, rank: number, model?: string) {
  return serviceCall<{ value: boolean }>('semanticGrade', { query, lineId, bookId, grade, rank, model: model ?? null, gradedAt: Date.now() })
}

export async function semanticGrades(query: string): Promise<Map<number, number>> {
  const r = await serviceCall<{ lineIds: number[], grades: number[] }>('semanticGrades', { query })
  return new Map((r.lineIds ?? []).map((id, i): [number, number] => [id, r.grades[i] ?? 0]))
}

export const semanticSetConsent = (consent: boolean, publish: boolean) =>
  serviceCall<SemanticFeedbackState>('semanticFeedbackConsent', { consent, publish })
export const semanticSendFeedback = () => serviceCall<{ sent: number, error: string }>('semanticFeedbackSend')
export const semanticDeleteFeedback = () => serviceCall<{ sent: number, error: string }>('semanticFeedbackDelete')

export function semanticProgressStream(signal?: AbortSignal) {
  return serviceStream<SemanticPackProgress>('semanticProgressStream', {}, signal)
}
