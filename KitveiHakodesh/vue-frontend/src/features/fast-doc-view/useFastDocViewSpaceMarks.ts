/**
 * Show / Hide ¶: the paragraph marks, the spaces (·), non-breaking spaces (°) and tabs (→, ← in a right-to-left paragraph; LibreOffice
 * inftxt.cxx CHAR_TAB / CHAR_TAB_RTL) of the drawn text, over it. WINDOWED: only the MOUNTED rows (pages) are measured,
 * and a key measures its own row (page) again, nothing else. Each gets one ::after (fastDocViewMarks.css) masked by an SVG with a shape at
 * each measured place; the mask is a rule of this composable's own style sheet, chosen by an attribute on it - so no
 * text, no element and no inline style is added: the caret, the edit offsets and what is copied stay as they are.
 */
import { onScopeDispose, watch, type Ref } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE } from './fastDocViewEditableParts'

const MARKS_ATTRIBUTE = 'data-fdv-space-marks'
const ROOT = `[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`
const PARAGRAPH = 'p, h1, h2, h3, h4, h5, h6, li, td, th, div'
const NO_MARKS = 'linear-gradient(transparent, transparent)'
let lastId = 0

/** What one mask is drawn over: the block around the text (continuous view), or a whole page (its blocks are cut into columns). */
const surfaceOf = (root: Element) => root.closest<HTMLElement>('.paged-page') ?? root.parentElement!

export function useFastDocViewSpaceMarks(host: Ref<HTMLElement | null>, shown: Ref<boolean>) {
  const hostWindow = useHostWindow()
  let stop: (() => void) | null = null

  function start(element: HTMLElement): () => void {
    const view = hostWindow as unknown as typeof globalThis & Window
    const doc = element.ownerDocument
    const sheet = new view.CSSStyleSheet()
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]
    const surfaces = new Map<HTMLElement, { rule: CSSStyleRule; mask: string }>()
    const dirty = new Set<HTMLElement>()
    let frame = 0

    function measureSoon(surface: HTMLElement) {
      dirty.add(surface)
      frame ||= hostWindow.requestAnimationFrame(() => {
        frame = 0
        const due = [...dirty].filter((s) => surfaces.has(s))
        dirty.clear()
        // every read before any write: one layout
        const masks = due.map(maskOf)
        due.forEach((surface, i) => {
          const marked = surfaces.get(surface)!
          if (marked.mask === masks[i]) return
          const mask = marked.mask = masks[i]!
          const show = () => { if (marked.mask === mask) marked.rule.style.setProperty('mask-image', mask) }
          if (mask === NO_MARKS) return show()
          // decoded before it is shown: a mask still loading would blank the marks for a frame at every key
          const image = new view.Image()
          image.src = mask.slice(5, -2)
          image.decode().then(show, show)
        })
      })
    }

    // a surface laid out again (first drawn, zoom, width, font, wrapping)
    const resizes = new view.ResizeObserver((entries) => { for (const entry of entries) measureSoon(entry.target as HTMLElement) })

    /** The mounted surfaces followed: new ones marked (measured by the resize observer's first call), gone ones forgotten. */
    function followSurfaces() {
      const mounted = new Set([...element.querySelectorAll(ROOT)].map(surfaceOf))
      for (const [surface, { rule }] of surfaces) {
        if (mounted.has(surface)) continue
        surfaces.delete(surface)
        resizes.unobserve(surface)
        surface.removeAttribute(MARKS_ATTRIBUTE)
        const index = [...sheet.cssRules].indexOf(rule)
        if (index >= 0) sheet.deleteRule(index)
      }
      for (const surface of mounted) {
        if (surfaces.has(surface)) continue
        const id = ++lastId
        const index = sheet.insertRule(`[${MARKS_ATTRIBUTE}="${id}"]::after { mask-image: ${NO_MARKS} }`, sheet.cssRules.length)
        surfaces.set(surface, { rule: sheet.cssRules[index] as CSSStyleRule, mask: NO_MARKS })
        surface.setAttribute(MARKS_ATTRIBUTE, String(id))
        resizes.observe(surface)
      }
    }

    const changes = new view.MutationObserver((records) => {
      let surfacesChanged = false
      for (const record of records) {
        const at = record.target.nodeType === Node.ELEMENT_NODE ? record.target as Element : record.target.parentElement
        const root = at?.closest(ROOT)
        if (!root) {
          if (record.type === 'childList' || record.attributeName === FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE) surfacesChanged = true
          // a page filled again: that page only
          const page = record.type === 'childList' ? at?.closest<HTMLElement>('.paged-page') : null
          if (page) measureSoon(page)
          continue
        }
        if (record.attributeName === FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE) surfacesChanged = true
        measureSoon(surfaceOf(root))
      }
      if (surfacesChanged) followSurfaces()
    })
    // style: the tab stops' widths are set on the tab spans after the text is drawn; the root attribute: a page's blocks
    // become text roots after they are added
    changes.observe(element, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE] })
    const fontsLoaded = () => { for (const surface of surfaces.keys()) measureSoon(surface) }
    doc.fonts.addEventListener('loadingdone', fontsLoaded)
    followSurfaces()

    return () => {
      changes.disconnect()
      resizes.disconnect()
      doc.fonts.removeEventListener('loadingdone', fontsLoaded)
      if (frame) hostWindow.cancelAnimationFrame(frame)
      for (const surface of surfaces.keys()) surface.removeAttribute(MARKS_ATTRIBUTE)
      surfaces.clear()
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== sheet)
    }
  }

  watch([host, shown], ([element, on]) => {
    stop?.()
    stop = element && on ? start(element) : null
  }, { immediate: true, flush: 'post' })
  onScopeDispose(() => stop?.())
}

/** The box of a paragraph's last content in document order - its last character, or a picture after it; null when it is empty. */
function lastBox(paragraph: HTMLElement, range: Range): { box: DOMRect; isText: boolean } | null {
  const view = paragraph.ownerDocument.defaultView!
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  while (walker.lastChild()) { /* down to the deepest last node */ }
  for (let node: Node | null = walker.currentNode; node && node !== paragraph; node = walker.previousNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      const length = (node as Text).data.length
      if (!length || node.parentElement!.closest('.list-marker, svg')) continue
      range.setStart(node, length - 1)
      range.setEnd(node, length)
      const box = [...range.getClientRects()].at(-1)
      if (box?.height) return { box, isText: true }
    } else if ((node as Element).matches('img, svg') && !(node as Element).closest('.list-marker')) {
      let floats = false
      for (let at: Element | null = node as Element; at && at !== paragraph; at = at.parentElement) {
        const style = view.getComputedStyle(at)
        if (style.float !== 'none' || style.position === 'absolute') { floats = true; break }
      }
      const box = (node as Element).getBoundingClientRect()
      if (!floats && box.height) return { box, isText: false }
    }
  }
  return null
}

/** The mask with the marks of every text root drawn on `target`: an SVG in the element's own pixels. */
function maskOf(target: HTMLElement): string {
  const box = target.getBoundingClientRect()
  const width = target.clientWidth, height = target.clientHeight
  if (!box.width || !box.height || !width || !height) return NO_MARKS
  // a zoomed or transformed page: measured pixels to the element's own
  const scaleX = target.offsetWidth / box.width, scaleY = target.offsetHeight / box.height
  const left = box.left + target.clientLeft / scaleX, top = box.top + target.clientTop / scaleY
  const n = (value: number) => Math.round(value * 10) / 10
  const doc = target.ownerDocument
  const range = doc.createRange()
  const view = doc.defaultView!
  // a page shows one column of its blocks, cut at the body's top and bottom
  const clip = target.querySelector('.paged-page-body')?.getBoundingClientRect()
  const rightToLeft = new Map<Element | null, boolean>()
  let dots = '', rings = '', arrows = '', marks = '', em = 0
  const isOutside = (x: number, y: number) => !!clip && (x < box.left || x > box.right || y < clip.top || y > clip.bottom)
  for (const root of target.querySelectorAll(ROOT)) {
    for (const paragraph of root.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6')) {
      const style = view.getComputedStyle(paragraph)
      const rtl = style.direction === 'rtl'
      rightToLeft.set(paragraph, rtl)
      const own = paragraph.getBoundingClientRect()
      if (!own.width || !paragraph.offsetWidth) continue
      const font = parseFloat(style.fontSize) * own.width / paragraph.offsetWidth * scaleY * 0.9
      const end = lastBox(paragraph, range)
      let x: number, y: number
      if (end) {
        // the line's outermost box on the paragraph's end side (a left-to-right word may end a right-to-left line), in the
        // last content's own column: a paragraph cut by a page edge runs on in another one
        const middle = (end.box.top + end.box.bottom) / 2, centre = (end.box.left + end.box.right) / 2
        const column = [...paragraph.getClientRects()].find((r) => centre >= r.left && centre <= r.right && middle >= r.top && middle <= r.bottom) ?? own
        // text boxes only: a floated picture beside the line is not its end
        const boxes = [end.box]
        const texts = doc.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
        for (let node = texts.nextNode(); node; node = texts.nextNode()) {
          // a tab's width is its span's padding, outside its text
          if (node.parentElement!.classList.contains('tab-space')) { boxes.push(node.parentElement!.getBoundingClientRect()); continue }
          range.selectNodeContents(node)
          boxes.push(...range.getClientRects())
        }
        const line = boxes.filter((r) => {
          const at = (r.left + r.right) / 2
          return r.top <= middle && r.bottom >= middle && at >= column.left && at <= column.right
        })
        x = rtl ? Math.min(...line.map((r) => r.left)) : Math.max(...line.map((r) => r.right))
        // a raised last box (a note's reference): the height of the line's full-size text
        const text = line.filter((r) => r.height * scaleY <= font * 2.2).sort((a, b) => b.height - a.height)[0]
        y = end.isText && text ? (text.top + text.bottom) / 2 : end.isText ? middle : end.box.bottom - font * 0.5 / scaleY
      } else {
        x = style.textAlign === 'center' ? (own.left + own.right) / 2 : (style.textAlign === 'right' || (rtl && style.textAlign !== 'left' && style.textAlign !== 'end')) ? own.right : own.left
        y = (own.top + own.bottom) / 2
      }
      if (isOutside(x, y)) continue
      em ||= font * 1.4
      marks += `<text x="${n((x - left) * scaleX + (rtl ? -1 : 1))}" y="${n((y - top) * scaleY + font * 0.35)}" font-size="${n(font)}" text-anchor="${rtl ? 'end' : 'start'}">\u00B6</text>`
    }
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const text = node.data
      if (!/[ \u00A0\t]/.test(text)) continue
      const parent = node.parentElement!
      const isTabSpan = parent.classList.contains('tab-space')
      // list labels, fields, note marks, pictures: drawn, not typed
      const locked = parent.closest(FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR)
      if (!isTabSpan && locked && root.contains(locked)) continue
      for (let i = 0; i < text.length; i++) {
        const char = text[i]
        if (char !== ' ' && char !== '\u00A0' && char !== '\t') continue
        let rect: DOMRect | undefined
        if (isTabSpan) rect = parent.getBoundingClientRect()      // its width is the span's padding (fastDocViewTabs)
        else {
          range.setStart(node, i)
          range.setEnd(node, i + 1)
          for (const r of range.getClientRects()) if (r.width > 0) { rect = r; break }
        }
        if (!rect || rect.width <= 0) continue                    // collapsed: not drawn
        const middleX = rect.left + rect.width / 2, middleY = rect.top + rect.height / 2
        if (isOutside(middleX, middleY)) continue
        const x = (middleX - left) * scaleX, y = (middleY - top) * scaleY
        const size = rect.height * scaleY
        em ||= size
        if (char === ' ') dots += `M${n(x)} ${n(y)}h0`
        else if (char === '\u00A0') { const r = size * 0.09; rings += `M${n(x - r)} ${n(y - size * 0.15)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0` }
        else {
          const paragraph = parent.closest(PARAGRAPH)
          let rtl = rightToLeft.get(paragraph)
          if (rtl === undefined) rightToLeft.set(paragraph, rtl = view.getComputedStyle(paragraph ?? root).direction === 'rtl')
          const half = Math.min(rect.width * scaleX - 2, size * 0.7) / 2
          if (half <= 0) continue
          const way = rtl ? -1 : 1, head = Math.min(half, size * 0.14)
          arrows += `M${n(x - way * half)} ${n(y)}H${n(x + way * half)}m${n(-way * head)} ${n(-head)}l${n(way * head)} ${n(head)}l${n(-way * head)} ${n(head)}`
        }
      }
    }
  }
  if (!dots && !rings && !arrows && !marks) return NO_MARKS
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round">`
    + (dots ? `<path stroke-width="${n(Math.max(1.5, em * 0.1))}" d="${dots}"/>` : '')
    + (rings || arrows ? `<path stroke-width="${n(Math.max(1, em * 0.045))}" d="${rings}${arrows}"/>` : '')
    + (marks ? `<g fill="#000" stroke="none" font-family="Segoe UI, sans-serif">${marks}</g>` : '') + '</svg>'
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}
