/**
 * Pictures of the FastDocView page. The library's block HTML carries a picture as
 * `<img data-word-picture="ID" width height loading="lazy" decoding="async">` without a source:
 * the bytes never ride in the block window. This composable gives each such image its `src`
 * (the api's `pictureSource`: the service's GET URL in dev, an object URL in the hosted app),
 * one picture per request and only for the blocks being shown. Until the source is known the
 * image keeps its width / height, so the row does not jump; the block re-renders once it is.
 *
 * Sources are kept per open document in a bounded map (oldest out first); object URLs are
 * revoked when they leave it, when the document changes and when the page goes away.
 */
import { onScopeDispose, shallowRef, watch } from 'vue'
import type { FastDocViewApi } from '@/webview-host/fastDocViewApi'

/** The attribute the library writes (WordPictureHtml.PictureIdAttribute). */
export const FAST_DOC_VIEW_PICTURE_ATTRIBUTE = 'data-word-picture'
/** Sources kept at most: far more than one screen of pictures, small next to the window cache. */
const MAX_PICTURE_SOURCES = 256

const PICTURE_ATTRIBUTE_PATTERN = /data-word-picture="([^"]*)"/g

/** A Torat Emet book's own picture (`<img src="../pics/x.png">`, relative to its install's Pics folder) becomes a picture id the service resolves (`te:` + the source). */
const BOOK_PICTURE_PATTERN = /<img src="([^":]+)"/g
function withBookPictureIds(html: string): string {
  return html.includes('<img src="') ? html.replace(BOOK_PICTURE_PATTERN, (_all, source: string) => {
    let plain = decodeAttribute(source)
    try { plain = decodeURIComponent(plain) } catch { /* a name with a bare % stays as written */ }
    return `<img class="word-picture" ${FAST_DOC_VIEW_PICTURE_ATTRIBUTE}="${encodeAttribute('te:' + plain)}"`
  }) : html
}

function decodeAttribute(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

function encodeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

/**
 * `onMissing`: a picture came back empty (hosted: the service answers empty for a document that changed on disk and
 * closed, too) - once per document, so the page can check the document is still open and reopen it if not.
 * `opened`: changes when a document is opened, not when a save gives the same one a new id. The blocks shown stay then,
 * and so do the pictures read for them (VS Code textFileEditorModel.ts handleSaveSuccess: a save changes no content).
 */
export function useFastDocViewPictures(api: Pick<FastDocViewApi, 'pictureSource'>, documentId: () => string | undefined,
                                       onMissing?: (documentId: string) => void, isBookPictures: () => boolean = () => false,
                                       opened: () => unknown = documentId) {
  /** pictureId -> source, for the current document; replaced (not mutated) so renders that read it re-run. */
  const sources = shallowRef(new Map<string, string>())
  /** pictureId -> its load under way */
  const pending = new Map<string, Promise<void>>()
  const failed = new Set<string>()
  let missingReportedFor: string | undefined

  function revoke(source: string) {
    if (source.startsWith('blob:')) URL.revokeObjectURL(source)
  }

  function clear() {
    for (const source of sources.value.values()) revoke(source)
    sources.value = new Map()
    pending.clear()
    failed.clear()
  }

  /** The same document under its saved copy's id: a source that is an address of the old copy goes, one that holds the picture stays. */
  function followSavedCopy() {
    const kept = [...sources.value].filter(([, source]) => source.startsWith('blob:'))
    if (kept.length < sources.value.size) sources.value = new Map(kept)
  }

  watch([opened, documentId], ([now], [before]) => { if (now !== before) clear(); else followSavedCopy() })
  onScopeDispose(clear)

  function load(id: string, pictureId: string): Promise<void> {
    // registered before the read starts (a synchronous failure must not leave a settled entry behind), removed only by
    // its own read (a read of the previous document must not remove the current document's entry for the same id)
    // which opening asks is known now: by the time the read starts, another document may be shown
    const of = opened()
    const loading: Promise<void> = Promise.resolve().then(() => loadSource(id, pictureId, of)).finally(() => {
      if (pending.get(pictureId) === loading) pending.delete(pictureId)
    })
    pending.set(pictureId, loading)
    return loading
  }

  /** Asked for under the copy's id now, by the blocks that show it. */
  function askAgain(pictureId: string) {
    pending.delete(pictureId)
    sources.value = new Map(sources.value)
  }

  async function loadSource(id: string, pictureId: string, of: unknown) {
    try {
      const source = await api.pictureSource(id, pictureId)
      if (opened() !== of) { if (source) revoke(source); return }
      // saved meanwhile: a picture that came is the same one, any other answer is the old copy's
      if (documentId() !== id && !source?.startsWith('blob:')) { askAgain(pictureId); return }
      // no such picture (or the document closed meanwhile): the sized empty box stays, silently
      if (!source) {
        failed.add(pictureId)
        if (missingReportedFor !== id) { missingReportedFor = id; onMissing?.(id) }
        return
      }
      const next = new Map(sources.value)
      next.set(pictureId, source)
      while (next.size > MAX_PICTURE_SOURCES) {
        const [oldestId, oldest] = next.entries().next().value as [string, string]
        next.delete(oldestId)
        revoke(oldest)
      }
      sources.value = next
    } catch (error) {
      // a picture the service cannot give (gone, a format it does not serve) keeps its empty box
      // (the service call already printed its failure; one line per document, not per picture)
      if (opened() !== of) return
      if (documentId() !== id) { askAgain(pictureId); return }
      if (failed.size === 0) console.warn(`[fast-doc-view] picture ${pictureId}`, error)
      failed.add(pictureId)
    }
  }

  /** The block (or note) HTML with a `src` on every picture whose source is known; the others are requested. */
  function withPictureSources(source: string): string {
    const html = isBookPictures() ? withBookPictureIds(source) : source
    const id = documentId()
    if (!id || !html.includes(FAST_DOC_VIEW_PICTURE_ATTRIBUTE)) return html
    const known = sources.value
    return html.replace(PICTURE_ATTRIBUTE_PATTERN, (attribute, encoded: string) => {
      const pictureId = decodeAttribute(encoded)
      const source = known.get(pictureId)
      if (source) return `${attribute} src="${encodeAttribute(source)}"`
      if (!pending.has(pictureId) && !failed.has(pictureId)) void load(id, pictureId)
      return attribute
    })
  }

  /**
   * withPictureSources once the HTML's pictures have their sources (or failed): for HTML shown once and not
   * re-rendered when a source arrives (the note tooltip).
   */
  async function withLoadedPictureSources(source: string): Promise<string> {
    const html = isBookPictures() ? withBookPictureIds(source) : source
    const id = documentId(), of = opened()
    if (!id || !html.includes(FAST_DOC_VIEW_PICTURE_ATTRIBUTE)) return html
    withPictureSources(html)     // starts the missing loads
    const loads: Promise<void>[] = []
    for (const match of html.matchAll(PICTURE_ATTRIBUTE_PATTERN)) {
      const loading = pending.get(decodeAttribute(match[1]!))
      if (loading) loads.push(loading)
    }
    await Promise.all(loads)
    return opened() === of ? withPictureSources(html) : html   // another document meanwhile: its sources do not apply
  }

  /**
   * What withPictureSources' result for `html` depends on beyond the HTML: the known sources while the HTML has a
   * picture (read reactively), else null - a caller keeping its result knows when to make it again.
   */
  function sourcesFor(html: string): ReadonlyMap<string, string> | null {
    return html.includes(FAST_DOC_VIEW_PICTURE_ATTRIBUTE) || (isBookPictures() && html.includes('<img src="')) ? sources.value : null
  }

  return { withPictureSources, withLoadedPictureSources, sourcesFor, sourceCount: () => sources.value.size }
}
