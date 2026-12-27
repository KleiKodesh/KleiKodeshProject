import { useEventListener } from '@vueuse/core'
import { onBeforeUnmount, shallowRef, watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import type { PdfScroller } from './usePdfScroller'
import type { PdfEditing } from './usePdfEditing'
import type { PdfPageEdits } from './usePdfPageEdits'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Obj = any

/** A rectangle as fractions (0..1) of a page's width and height, in the page as shown. */
interface Region { x0: number; y0: number; x1: number; y1: number }

/** Smallest crop drag (px) that counts as a region. */
const MIN_DRAG = 8

/**
 * The editing bar's crop and blur-overlay tools.
 * - Crop: drag a rectangle; it waits for a choice in the bar (this page / all pages / cancel); the
 *   pages are then cropped (their visible area; nothing is cut out of the file) like any page edit.
 * - Blur overlay brush: press, paint, release. Everything painted in one press is ONE blurred
 *   picture, added over the page as a picture annotation (PDF.js's stamp editor), so it can be
 *   moved, resized, deleted and undone like an added image. The page's own text and content stay
 *   in the file underneath. The brush radius is `editing.params.blurRadius`.
 */
export function usePdfRegionTools(pdf: PdfScroller, editing: PdfEditing, pageEdits: PdfPageEdits) {
  const hostWindow = useHostWindow()
  const viewer = () => pdf.viewer.value as Obj
  const container = () => viewer()?.container as HTMLElement | undefined

  /** The crop rectangle waiting for the bar's answer. */
  const pending = shallowRef<{ pageIndex: number; region: Region } | null>(null)

  /** The page under a window point: its index and its drawn area. */
  function pageAt(x: number, y: number): { index: number; area: DOMRect } | null {
    const v = viewer()
    if (!v) return null
    for (let i = 0; i < v.pagesCount; i++) {
      const view = v.getPageView(i)
      const el: HTMLElement | undefined = view?.div?.querySelector('.canvasWrapper') ?? view?.div
      if (!el) continue
      const area = el.getBoundingClientRect()
      if (x >= area.left && x <= area.right && y >= area.top && y <= area.bottom) return { index: i, area }
    }
    return null
  }
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

  // -- Crop: the rubber band (shown while dragging, and while the crop waits for the bar).
  let band: HTMLElement | null = null
  function showBand(rect: { left: number; top: number; width: number; height: number }) {
    if (!band) {
      band = hostWindow.document.createElement('div')
      band.style.cssText = 'position:fixed;z-index:8999;pointer-events:none;box-sizing:border-box;border:1.5px dashed #fff;outline:1px solid rgba(0,0,0,.6);background:rgba(0,120,215,.18);'
      hostWindow.document.body.append(band)
    }
    band.style.left = `${rect.left}px`
    band.style.top = `${rect.top}px`
    band.style.width = `${rect.width}px`
    band.style.height = `${rect.height}px`
  }
  function hideBand() {
    band?.remove()
    band = null
  }
  let drag: { index: number; area: DOMRect; startX: number; startY: number } | null = null
  const dragRect = (d: NonNullable<typeof drag>, e: { clientX: number; clientY: number }) => {
    const x = clamp(e.clientX, d.area.left, d.area.right)
    const y = clamp(e.clientY, d.area.top, d.area.bottom)
    return new DOMRect(Math.min(d.startX, x), Math.min(d.startY, y), Math.abs(x - d.startX), Math.abs(y - d.startY))
  }

  // -- Blur brush: one stroke = one picture.
  interface Stroke {
    index: number
    area: DOMRect
    /** Canvas pixels per CSS pixel of the page. */
    k: number
    /** The painted shape (black on transparent), in page-canvas pixels. */
    mask: HTMLCanvasElement
    /** The page, blurred. */
    soft: HTMLCanvasElement
    /** What the reader sees while painting: the blurred page inside the painted shape. */
    preview: HTMLCanvasElement
    last: { x: number; y: number }
    box: { x0: number; y0: number; x1: number; y1: number }
    redraw: number | null
  }
  let stroke: Stroke | null = null

  /** The page canvas blurred as strongly as the slider says (the strength is in points of the page, so it looks the same at any zoom). */
  function softPage(view: Obj, source: HTMLCanvasElement): HTMLCanvasElement {
    const pageWidth: number = view.viewport?.rawDims?.pageWidth ?? 612
    const soft = source.ownerDocument.createElement('canvas')
    soft.width = source.width
    soft.height = source.height
    const ctx = soft.getContext('2d')!
    ctx.filter = `blur(${Math.max(1, Math.round((editing.params.blurStrength * source.width) / pageWidth))}px)`
    ctx.drawImage(source, 0, 0)
    return soft
  }

  function startStroke(index: number, area: DOMRect, e: PointerEvent) {
    const view = viewer().getPageView(index)
    const source: HTMLCanvasElement | null = view?.div?.querySelector('.canvasWrapper canvas') ?? null
    if (!source) return
    const doc = source.ownerDocument
    const k = source.width / area.width
    const soft = softPage(view, source)
    const mask = doc.createElement('canvas')
    mask.width = source.width
    mask.height = source.height
    const preview = doc.createElement('canvas')
    preview.width = source.width
    preview.height = source.height
    preview.style.cssText = `position:fixed;z-index:8999;pointer-events:none;left:${area.left}px;top:${area.top}px;width:${area.width}px;height:${area.height}px;`
    hostWindow.document.body.append(preview)
    const start = { x: (e.clientX - area.left) * k, y: (e.clientY - area.top) * k }
    stroke = { index, area, k, mask, soft, preview, last: start, box: { x0: start.x, y0: start.y, x1: start.x, y1: start.y }, redraw: null }
    paint(start, start)
  }
  /** Paint a round-capped segment into the stroke's shape and grow its box. */
  function paint(from: { x: number; y: number }, to: { x: number; y: number }) {
    const s = stroke!
    const r = Math.max(1, editing.params.blurRadius) * s.k
    const ctx = s.mask.getContext('2d')!
    ctx.strokeStyle = '#000'
    ctx.fillStyle = '#000'
    ctx.lineWidth = 2 * r
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(to.x, to.y, r, 0, Math.PI * 2)
    ctx.fill()
    s.box.x0 = Math.min(s.box.x0, to.x - r)
    s.box.y0 = Math.min(s.box.y0, to.y - r)
    s.box.x1 = Math.max(s.box.x1, to.x + r)
    s.box.y1 = Math.max(s.box.y1, to.y + r)
    s.last = to
    s.redraw ??= hostWindow.requestAnimationFrame(() => {
      s.redraw = null
      drawPreview(s)
    })
  }
  /** The shape filled with the blurred page. */
  function blurInShape(into: CanvasRenderingContext2D, s: Stroke, x: number, y: number, w: number, h: number) {
    into.clearRect(0, 0, w, h)
    into.globalCompositeOperation = 'source-over'
    into.drawImage(s.mask, x, y, w, h, 0, 0, w, h)
    into.globalCompositeOperation = 'source-in'
    into.drawImage(s.soft, x, y, w, h, 0, 0, w, h)
    into.globalCompositeOperation = 'source-over'
  }
  function drawPreview(s: Stroke) {
    blurInShape(s.preview.getContext('2d')!, s, 0, 0, s.preview.width, s.preview.height)
  }
  async function finishStroke() {
    const s = stroke
    stroke = null
    if (!s) return
    if (s.redraw != null) hostWindow.cancelAnimationFrame(s.redraw)
    s.preview.remove()
    const cw = s.mask.width
    const ch = s.mask.height
    const x0 = clamp(Math.floor(s.box.x0), 0, cw), y0 = clamp(Math.floor(s.box.y0), 0, ch)
    const x1 = clamp(Math.ceil(s.box.x1), 0, cw), y1 = clamp(Math.ceil(s.box.y1), 0, ch)
    const w = x1 - x0
    const h = y1 - y0
    if (w < 1 || h < 1) return
    // One picture for the whole stroke: its box, blurred page inside the painted shape, clear elsewhere.
    const out = s.mask.ownerDocument.createElement('canvas')
    out.width = w
    out.height = h
    blurInShape(out.getContext('2d')!, s, x0, y0, w, h)
    const blob: Blob | null = await new Promise((resolve) => out.toBlob(resolve, 'image/png'))
    const region = { x0: x0 / cw, y0: y0 / ch, x1: x1 / cw, y1: y1 / ch }
    // Done at release: PDF.js selects the new picture, so the bar's delete / comment act on it
    // (its own popup over it is hidden: pdfReaderTheme.css).
    const editor = placePicture(s.index, blob, region)
    if (!editor || !(await isDrawn(editor))) tellBlurFailed()
  }
  /** The reader believes the area is covered: that it is not is always told. */
  const tellBlurFailed = () => showToast(t('pdfReader.edit.blurFailed'), { variant: 'error' })
  /** A picture editor is there once its canvas is drawn; one whose picture cannot be read is taken away by PDF.js (stamp.js #getBitmapFetched). */
  async function isDrawn(editor: Obj): Promise<boolean> {
    const doc = pdf.pdfDocument.value
    while (!editor.div?.querySelector('canvas') && pdf.pdfDocument.value === doc) {
      if (pdf.editManagers.getUiManager()?.getEditor(editor.id) !== editor) return false
      await new Promise((r) => hostWindow.requestAnimationFrame(r))
    }
    return true
  }
  /** The picture over the page as PDF.js's picture editor, at this place and size (a size set before the picture loads is kept). */
  function placePicture(index: number, blob: Blob | null, region: Region): Obj | null {
    const layer = viewer().getPageView(index)?.annotationEditorLayer?.annotationEditorLayer
    if (!layer || !blob) return null
    const box: DOMRect = layer.div.getBoundingClientRect()
    const editor = layer.createAndAddNewEditor(
      { offsetX: region.x0 * box.width, offsetY: region.y0 * box.height },
      false,
      { bitmapFile: new File([blob], 'blur.png', { type: 'image/png' }) },
    )
    if (!editor) return null
    editor.width = region.x1 - region.x0
    editor.height = region.y1 - region.y0
    return editor
  }

  // -- Pointer
  useEventListener(container, 'pointerdown', (e: PointerEvent) => {
    const tool = editing.regionTool.value
    if (!tool || e.button !== 0) return
    // The press is ours: PDF.js (selection, links, new editors) does not see it.
    e.preventDefault()
    e.stopPropagation()
    const hit = pageAt(e.clientX, e.clientY)
    if (!hit) return
    if (tool === 'blur') {
      startStroke(hit.index, hit.area, e)
      return
    }
    pending.value = null
    drag = { index: hit.index, area: hit.area, startX: e.clientX, startY: e.clientY }
    showBand(new DOMRect(e.clientX, e.clientY, 0, 0))
  }, { capture: true })
  // The click that follows the press must not reach PDF.js either (it would add an empty picture).
  useEventListener(container, 'click', (e: MouseEvent) => {
    if (!editing.regionTool.value) return
    e.preventDefault()
    e.stopPropagation()
  }, { capture: true })
  useEventListener(hostWindow, 'pointermove', (e: PointerEvent) => {
    moveRing(e)
    if (stroke) {
      const s = stroke
      paint(s.last, {
        x: clamp((e.clientX - s.area.left) * s.k, 0, s.mask.width),
        y: clamp((e.clientY - s.area.top) * s.k, 0, s.mask.height),
      })
    } else if (drag) showBand(dragRect(drag, e))
  })
  useEventListener(hostWindow, ['pointerup', 'pointercancel'], (e: PointerEvent) => {
    if (stroke) {
      // One stroke, one overlay; the blur mode stays on for the next one (the bar's OK ends it).
      void finishStroke().catch((error) => { console.error('[PdfRegionTools] blur overlay', error); tellBlurFailed() })
      return
    }
    const d = drag
    if (!d) return
    drag = null
    const final = dragRect(d, e)
    if (final.width < MIN_DRAG || final.height < MIN_DRAG) {
      hideBand()
      return
    }
    pending.value = {
      pageIndex: d.index,
      region: {
        x0: (final.left - d.area.left) / d.area.width,
        y0: (final.top - d.area.top) / d.area.height,
        x1: (final.right - d.area.left) / d.area.width,
        y1: (final.bottom - d.area.top) / d.area.height,
      },
    }
    showBand(final) // stays until the bar's answer
  })

  // A tool turned off (or another one picked) drops a waiting crop.
  watch(editing.regionTool, (tool) => {
    if (tool !== 'crop') cancelCrop()
    // The cursor says which tool is on (pdfReaderTheme.css): a crosshair for crop; for the blur
    // brush the pointer is replaced by a ring the size of the brush (below).
    container()?.classList.toggle('kk-region', tool === 'crop')
    container()?.classList.toggle('kk-region-blur', tool === 'blur')
    if (tool !== 'blur') removeRing()
  })

  // -- The blur brush's cursor: a ring as wide as the brush follows the pointer over the pages.
  let ring: HTMLElement | null = null
  function removeRing() {
    ring?.remove()
    ring = null
  }
  function moveRing(e: PointerEvent) {
    if (editing.regionTool.value !== 'blur') return
    const over = !!container()?.contains(e.target as Node)
    if (!over) {
      if (ring) ring.style.display = 'none'
      return
    }
    if (!ring) {
      ring = hostWindow.document.createElement('div')
      ring.style.cssText = 'position:fixed;z-index:9001;pointer-events:none;box-sizing:border-box;border-radius:50%;border:1.5px solid #fff;outline:1px solid rgba(0,0,0,.7);'
      hostWindow.document.body.append(ring)
    }
    const size = 2 * editing.params.blurRadius
    ring.style.display = 'block'
    // The ring blurs what is behind it, as strongly as the brush will (strength is in points of the page).
    const blur = Math.max(1, editing.params.blurStrength * (viewer()?.currentScale ?? 1) * (96 / 72))
    ring.style.backdropFilter = `blur(${blur}px)`
    ring.style.width = `${size}px`
    ring.style.height = `${size}px`
    ring.style.left = `${e.clientX - size / 2}px`
    ring.style.top = `${e.clientY - size / 2}px`
  }
  // The view closing mid-gesture leaves nothing behind in the window.
  onBeforeUnmount(() => {
    removeRing()
    hideBand()
    stroke?.preview.remove()
    container()?.classList.remove('kk-region', 'kk-region-blur')
  })

  // -- Crop
  function cancelCrop() {
    pending.value = null
    hideBand()
  }
  async function applyCrop(allPages: boolean) {
    const p = pending.value
    const v = viewer()
    const doc = pdf.pdfDocument.value
    if (!p || !v || !doc) return
    cancelCrop()
    editing.toggleRegionTool('crop') // the tool is done: back to reading
    const boxes = new Map<number, [number, number, number, number]>(), ids = pageEdits.pageIds.value      // (each page by its own number: the crop may wait its turn)
    const indices = allPages ? Array.from({ length: doc.numPages }, (_, i) => i) : [p.pageIndex]
    for (const i of indices) {
      const page = await doc.getPage(i + 1)
      // The page as shown (its own turn and the viewer's), so the dragged fractions map to its user space.
      const viewport = page.getViewport({ scale: 1, rotation: (page.rotate + v.pagesRotation) % 360 })
      const a = viewport.convertToPdfPoint(p.region.x0 * viewport.width, p.region.y0 * viewport.height)
      const b = viewport.convertToPdfPoint(p.region.x1 * viewport.width, p.region.y1 * viewport.height)
      boxes.set(ids[i]!, [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])])
    }
    await pageEdits.crop(boxes)
  }

  return { pending, applyCrop, cancelCrop }
}

export type PdfRegionTools = ReturnType<typeof usePdfRegionTools>
