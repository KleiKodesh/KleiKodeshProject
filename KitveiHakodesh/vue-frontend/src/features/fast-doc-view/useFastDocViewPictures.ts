/**
 * Pictures of the FastDocView page. The library's block HTML carries a picture as
 * `<img data-word-picture="ID" width height loading="lazy" decoding="async">` without a source:
 * the bytes never ride in the block window. This composable gives each such image its `src`
 * (the api's `pictureSource`: the service's GET URL in dev, an object URL in the hosted app),
 * one picture per request and only for the blocks being shown. Until the source is known the
 * image keeps its width / height, so the row does not jump; the block re-renders once it is.
 *
 * Sources are kept per open document in a bounded map (oldest out first); object URLs are
 * revoked when they leave it and when the page goes away. The same file under a new id (saved, read again): each
 * picture keeps the source it had until the new one can be drawn.
 */
import { onScopeDispose, shallowRef, watch } from 'vue'
import type { FastDocViewApi } from '@/webview-host/fastDocViewApi'
import { pictureReady } from './fastDocViewPictureReady'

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
 */
export function useFastDocViewPictures(api: Pick<FastDocViewApi, 'pictureSource'>, documentId: () => string | undefined,
                                       onMissing?: (documentId: string) => void, isBookPictures: () => boolean = () => false) {
  /** pictureId -> source, for the current document; replaced (not mutated) so renders that read it re-run. */
  const sources = shallowRef(new Map<string, string>())
  /** pictureId -> its load under way */
  const pending = new Map<string, Promise<void>>()
  const failed = new Set<string>()
  /** pictureId -> its source in the document's id before this one (the page shows one file), shown till the new one is ready. */
  const outdated = new Map<string, string>()
  let sourcesDocumentId: string | undefined
  let missingReportedFor: string | undefined

  function revoke(source: string) {
    if (source.startsWith('blob:')) URL.revokeObjectURL(source)
  }

  function dropOutdated(pictureId: string) {
    const source = outdated.get(pictureId)
    if (source === undefined) return
    outdated.delete(pictureId)
    revoke(source)
  }
  function startOver() {
    for (const [pictureId, source] of sources.value) { dropOutdated(pictureId); outdated.set(pictureId, source) }
    sources.value = new Map()
    pending.clear()
    failed.clear()
  }

  watch(documentId, (id) => {
    if (id === sourcesDocumentId) return
    sourcesDocumentId = id
    startOver()
  }, { immediate: true })
  onScopeDispose(() => { startOver(); for (const pictureId of [...outdated.keys()]) dropOutdated(pictureId) })

  function load(id: string, pictureId: string): Promise<void> {
    // registered before the read starts (a synchronous failure must not leave a settled entry behind), removed only by
    // its own read (a read of the previous document must not remove the current document's entry for the same id)
    const loading: Promise<void> = Promise.resolve().then(() => loadSource(id, pictureId)).finally(() => {
      if (pending.get(pictureId) === loading) pending.delete(pictureId)
    })
    pending.set(pictureId, loading)
    return loading
  }

  async function loadSource(id: string, pictureId: string) {
    try {
      const source = await api.pictureSource(id, pictureId)
      if (source && outdated.has(pictureId)) await pictureReady(source)
      if (documentId() !== id) { if (source) revoke(source); return }
      // no such picture (or the document closed meanwhile): the sized empty box stays, silently
      if (!source) {
        fail(pictureId)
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
      dropOutdated(pictureId)
    } catch (error) {
      // a picture the service cannot give (gone, a format it does not serve) keeps its empty box
      // (the service call already printed its failure; one line per document, not per picture)
      if (documentId() !== id) return
      if (failed.size === 0) console.warn(`[fast-doc-view] picture ${pictureId}`, error)
      fail(pictureId)
    }
  }
  function fail(pictureId: string) {
    failed.add(pictureId)
    if (!outdated.has(pictureId)) return
    dropOutdated(pictureId)
    sources.value = new Map(sources.value)      // (drawn again, without it)
  }

  /** The block (or note) HTML with a `src` on every picture whose source is known; the others are requested. */
  function withPictureSources(source: string): string {
    const html = isBookPictures() ? withBookPictureIds(source) : source
    const id = documentId()
    if (!id || !html.includes(FAST_DOC_VIEW_PICTURE_ATTRIBUTE)) return html
    const known = sources.value
    return html.replace(PICTURE_ATTRIBUTE_PATTERN, (attribute, encoded: string) => {
      const pictureId = decodeAttribute(encoded)
      if (!known.has(pictureId) && !pending.has(pictureId) && !failed.has(pictureId)) void load(id, pictureId)
      const source = known.get(pictureId) ?? outdated.get(pictureId)
      return source ? `${attribute} src="${encodeAttribute(source)}"` : attribute
    })
  }

  /**
   * withPictureSources once the HTML's pictures have their sources (or failed): for HTML shown once and not
   * re-rendered when a source arrives (the note tooltip).
   */
  async function withLoadedPictureSources(source: string): Promise<string> {
    const html = isBookPictures() ? withBookPictureIds(source) : source
    const id = documentId()
    if (!id || !html.includes(FAST_DOC_VIEW_PICTURE_ATTRIBUTE)) return html
    withPictureSources(html)     // starts the missing loads
    const loads: Promise<void>[] = []
    for (const match of html.matchAll(PICTURE_ATTRIBUTE_PATTERN)) {
      const loading = pending.get(decodeAttribute(match[1]!))
      if (loading) loads.push(loading)
    }
    await Promise.all(loads)
    return documentId() === id ? withPictureSources(html) : html   // another document meanwhile: its sources do not apply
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
