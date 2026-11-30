import { dbDelete, dbGet, dbUpdate } from '@/utils/persistence'
import { logError } from '@/utils/errorLog'

/**
 * The recovery draft of a PDF's unsaved edits (marks, notes, outline): PDF.js's update section
 * (what a Save would append to the file), kept in the app's own store (the WebView2 profile
 * beside the app - the same place the tabs and recents live; never a file in a user folder and
 * never the PDF itself). Small: marks only, never the document's bytes.
 *
 * Keyed by the file's path. It belongs to ONE state of the file: `length` and `anchor` (the last
 * bytes before the section) are checked by the host when the draft is applied (the same check a
 * Save makes), so a draft of a file that changed since is refused, never merged in wrongly.
 */
export interface PdfDraft {
  filePath: string
  /** Where the section starts in the file. */
  start: number
  /** The file length the section was built on. */
  length: number
  anchor: Uint8Array
  data: Uint8Array
  savedAt: number
  /** The viewer session that wrote it: its later writes replace it, another session's never do. */
  sessionId: string
}

const DRAFT_DB = 'app-pdf-drafts'

/** One key per file, whatever the path's slashes or case (Windows paths do not care). */
export function draftKey(filePath: string): string {
  return filePath.replace(/\\/g, '/').toLowerCase()
}

export function isPdfDraft(value: unknown): value is PdfDraft {
  const d = value as Partial<PdfDraft> | null
  return !!d
    && typeof d.filePath === 'string'
    && typeof d.sessionId === 'string'
    && typeof d.start === 'number' && typeof d.length === 'number' && typeof d.savedAt === 'number'
    && d.anchor instanceof Uint8Array && d.data instanceof Uint8Array && d.data.length > 0
}

/** PDF.js's update section as a draft; null when the section is empty (nothing to keep). */
export function draftFromSection(
  filePath: string,
  section: { data: Uint8Array; start: number; length: number; anchor: Uint8Array },
  sessionId: string,
  now = Date.now(),
): PdfDraft | null {
  if (!section.data.length) return null
  return { filePath, start: section.start, length: section.length, anchor: section.anchor, data: section.data, savedAt: now, sessionId }
}

/** The shape Save As takes for "this file plus this section". */
export function draftAsTail(d: PdfDraft) {
  return { offset: d.start, data: d.data, anchor: d.anchor, length: d.length }
}

/** Drafts of one file kept side by side, newest first. */
export const MAX_DRAFTS = 5

/**
 * The list after `draft` was written: this session's own earlier draft is replaced, any other
 * (an earlier session's, still undecided) stays behind it. Beyond MAX_DRAFTS the oldest goes.
 */
export function withDraft(list: PdfDraft[], draft: PdfDraft, max = MAX_DRAFTS): PdfDraft[] {
  const rest = list.filter((d) => d.sessionId !== draft.sessionId)
  return [draft, ...rest].slice(0, max)
}

/** The list without the entries `drop` names. */
export function withoutDrafts(list: PdfDraft[], drop: (d: PdfDraft) => boolean): PdfDraft[] {
  return list.filter((d) => !drop(d))
}

function asList(value: unknown): PdfDraft[] {
  const items = Array.isArray(value) ? value : [value]
  return items.filter(isPdfDraft).sort((a, b) => b.savedAt - a.savedAt)
}

async function update(filePath: string, change: (list: PdfDraft[]) => PdfDraft[]): Promise<void> {
  const key = draftKey(filePath)
  await dbUpdate<PdfDraft[]>(DRAFT_DB, key, (value) => change(asList(value)))
  // An emptied list leaves no key behind.
  const left = await dbGet<unknown>(DRAFT_DB, key)
  if (asList(left).length === 0) await dbDelete(DRAFT_DB, key)
}

export async function writePdfDraft(draft: PdfDraft): Promise<void> {
  await update(draft.filePath, (list) => withDraft(list, draft))
}

/** The kept drafts of a file, newest first. */
export async function readPdfDrafts(filePath: string): Promise<PdfDraft[]> {
  try {
    return asList(await dbGet<unknown>(DRAFT_DB, draftKey(filePath)))
  } catch {
    return []
  }
}

/** Remove drafts of a file: one session's (it saved or was given up) or one decided entry. */
export async function deletePdfDrafts(filePath: string, drop: (d: PdfDraft) => boolean): Promise<void> {
  try { await update(filePath, (list) => withoutDrafts(list, drop)) } catch (err) { logError('pdfDraft: deletePdfDrafts', err) /* nothing to delete */ }
}
