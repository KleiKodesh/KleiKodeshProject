/**
 * Semantic search (search by meaning) over the service: Core SemanticSearch does the work —
 * Pardes's model embeds the query, the engine searches Pardes's vectors, seforim.db gives the texts.
 * The page only calls these ops and shows what they return.
 */
import { serviceCall, serviceStream } from './serviceClient'
import type { BookSelectionRule, FtsSnippetText } from './seforimApi'
import type { FullTextSearchResult } from '@/features/full-text-search/fullTextSearchTypes'

export interface SemanticPackProgress {
  /** idle, listing, downloading, verifying, unpacking, staged, installed, failed, cancelled, uptodate, none, busyElsewhere, removed, damaged */
  phase: string
  done: number
  total: number
  tag: string
  error?: string | null
  /** Why an install failed: fullTextSearch.semantic.folder.error.* */
  errorCode?: string | null
  needsRestart: boolean
}

/** What a folder would install (Otzaria's mirror, or Pardes's pack), shown before installing from it. */
export interface SemanticFolderPlan {
  /** '' when the picker was closed */
  mirrorDir: string
  ok: boolean
  upToDate: boolean
  /** Pardes's pack number; 0 for Otzaria's vectors */
  pack: number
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
  /** What removing would free. */
  removableBytes: number
  /** The vectors are of another version of Otzaria's library than the open one: lines changed since are not found. */
  vectorsBehind: boolean
  /** Why the last check for a download failed: fullTextSearch.semantic.checkError.*; null when it did not. */
  checkErrorCode?: string | null
  /** For the log. */
  checkError?: string | null
  /** What a folder to install from holds for this library: otzaria (its mirror), pardes (its bundle); '' = nothing can be installed. */
  folderInstall: string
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
  /** error 'indexBuilding': how far the build is (0-100) and its time left; null = not known. */
  buildPercentage?: number | null
  buildEtaSeconds?: number | null
}

export const semanticStatus = () => serviceCall<SemanticSearchStatus>('semanticStatus')
export const semanticCheckUpdates = () => serviceCall<SemanticSearchStatus>('semanticCheckUpdates')
export const semanticInstall = () => serviceCall<SemanticPackProgress>('semanticInstall')
export const semanticCancelInstall = () => serviceCall<SemanticPackProgress>('semanticCancelInstall')
/** Opens the folder picker (its title: `title`), then reads the folder's plan; nothing is written. */
export const semanticFolderCheck = (title: string) => serviceCall<SemanticFolderPlan>('semanticFolderCheck', { mirrorDir: '', title })
/** Installs from the folder whose plan was shown; progress arrives on semanticProgressStream. */
export const semanticFolderInstall = (mirrorDir: string) => serviceCall<SemanticPackProgress>('semanticFolderInstall', { mirrorDir })
/** Deletes the pack to free the disk; it can be downloaded again. errorCode: '' = done, else fullTextSearch.semantic.removeError.*; error is for the log. */
export const semanticRemove = () => serviceCall<{ freed: number, errorCode: string, error: string }>('semanticRemove')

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
/** errorCode: '' = done, else fullTextSearch.semantic.feedbackError.*; error is for the log. */
export const semanticSendFeedback = () => serviceCall<{ sent: number, errorCode: string, error: string }>('semanticFeedbackSend')
export const semanticDeleteFeedback = () => serviceCall<{ sent: number, errorCode: string, error: string }>('semanticFeedbackDelete')

export function semanticProgressStream(signal?: AbortSignal) {
  return serviceStream<SemanticPackProgress>('semanticProgressStream', {}, signal)
}
