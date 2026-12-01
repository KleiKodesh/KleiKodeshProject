import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PageNumberPlace } from '@/stores/settingsStore'

/** PDF.js's AnnotationType.FREETEXT: its save writes these entries as text annotations with their own drawing. */
const FREETEXT_ANNOTATION = 3
/** PDF.js saves annotationStorage entries under this key prefix (AnnotationEditorPrefix). */
const STORAGE_PREFIX = 'pdfjs_internal_editor_kk-pagenumber-'
const FONT_SIZE = 12
const MARGIN = 14

const HEBREW_UNITS = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט']
const HEBREW_TENS = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ']
const HEBREW_HUNDREDS = ['', 'ק', 'ר', 'ש', 'ת']

/** A Hebrew numeral as the `hebrew` CSS counter style writes it (15 = טו, 16 = טז; 1000 and up with a geresh). */
export function hebrewNumeral(n: number): string {
  if (n <= 0) return String(n)
  let out = ''
  let hundreds = Math.floor((n % 1000) / 100)
  while (hundreds > 4) { out += 'ת'; hundreds -= 4 }
  out += HEBREW_HUNDREDS[hundreds]
  const rest = n % 100
  if (rest === 15) out += 'טו'
  else if (rest === 16) out += 'טז'
  else out += HEBREW_TENS[Math.floor(rest / 10)]! + HEBREW_UNITS[rest % 10]!
  if (n >= 1000) out = hebrewNumeral(Math.floor(n / 1000)) + "'" + out
  return out
}

/**
 * Puts a page number on every page of the document as a text annotation, in the document's annotationStorage:
 * the next Save writes them into the file (PDF.js's own save, in its update section). `place` is where on the
 * page as it is shown (top / bottom / left / right). Returns how many were put, and an undo.
 */
export async function stagePageNumbers(doc: PDFDocumentProxy, place: Exclude<PageNumberPlace, 'none'>, hebrew: boolean): Promise<{ count: number; undo: () => void }> {
  const storage = doc.annotationStorage
  const keys: string[] = []
  for (let index = 0; index < doc.numPages; index++) {
    const page = await doc.getPage(index + 1)
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view
    const userWidth = x1 - x0
    const userHeight = y1 - y0
    const turn = ((page.rotate % 360) + 360) % 360
    const shownWidth = turn % 180 === 0 ? userWidth : userHeight
    const shownHeight = turn % 180 === 0 ? userHeight : userWidth
    const text = hebrew ? hebrewNumeral(index + 1) : String(index + 1)
    const width = Math.max(FONT_SIZE * 1.4, FONT_SIZE * 0.65 * text.length + 6)
    const height = FONT_SIZE * 1.4
    // the box's top-left corner as the page is shown (y down)
    const left = place === 'left' ? MARGIN : place === 'right' ? shownWidth - MARGIN - width : (shownWidth - width) / 2
    const top = place === 'top' ? MARGIN : place === 'bottom' ? shownHeight - MARGIN - height : (shownHeight - height) / 2
    // shown (x right, y down) to the page's own space (y up), for the page's turn
    const toUser = (shownX: number, shownY: number): [number, number] =>
      turn === 90 ? [shownY, shownX]
        : turn === 180 ? [userWidth - shownX, shownY]
          : turn === 270 ? [userWidth - shownY, userHeight - shownX]
            : [shownX, userHeight - shownY]
    const [ax, ay] = toUser(left, top)
    const [bx, by] = toUser(left + width, top + height)
    const key = `${STORAGE_PREFIX}${index}`
    keys.push(key)
    storage.setValue(key, {
      annotationType: FREETEXT_ANNOTATION,
      pageIndex: index,
      value: text,
      color: [0, 0, 0],
      fontSize: FONT_SIZE,
      rotation: turn,
      rect: [x0 + Math.min(ax, bx), y0 + Math.min(ay, by), x0 + Math.max(ax, bx), y0 + Math.max(ay, by)],
      structTreeParentId: null,
    })
  }
  return { count: keys.length, undo: () => { for (const k of keys) storage.remove(k) } }
}
