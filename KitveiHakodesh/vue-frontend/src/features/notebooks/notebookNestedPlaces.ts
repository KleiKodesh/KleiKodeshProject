/**
 * The places of a drawn paragraph (or table) in the file's text of it, where the drawing holds what the file's text does not count: a link that
 * holds a field's code (a contents entry with its page number) and a simple field (the service's DocxLinks.LeftWhole, DocxNestedPlaces). These have no
 * length in the file's text, so an offset does not tell their two sides: a place there has the count of them before it too (the
 * service's DocxNestedPlace). In LibreOffice the sides are two places, a field being one character (sw/source/core/txtnode/ndtxt.cxx
 * SwTextNode::InsertText). VS Code converts a view's place over text the model does not hold in the same way (modelLineProjectionData.ts
 * translateToInputOffset), but its two sides of injected text are one model place, told apart only in the view (PositionAffinity): text typed there has no side.
 */
import type { DrawnPiece, DrawnText } from './notebookDomText'

/** One of them: its place in the file's text, and in the drawing's text its start, end and the fields before and past it (fieldPartsBefore). */
export interface NestedPart { inFile: number; start: number; end: number; fieldsBefore: number; fieldsAfter: number }

/** `nested`: how many of the parts at `offset` are before the place; `beside`: how many there are. */
export interface NestedPlace { offset: number; nested: number; beside: number }

export interface NestedPlaces {
  parts: NestedPart[]
  /** A drawn place in the file's text; null: inside a link the file's text does not count. */
  inFile(offset: number, fields?: number): NestedPlace | null
  /** How many parts stand at `offset` of the file's text. */
  besideAt(offset: number): number
  /** A place of the file's text in the drawing; `field`: right before or after that field part (counted from 1), whose sides the drawn offset does not tell. */
  drawn(offset: number, nested?: number): { offset: number; field?: { ordinal: number; isAfter: boolean } }
}

/**
 * The drawing lined up with the file's `text`: every character outside the parts is the same, in order. A link's text is counted or not as
 * makes the two the same. Null: they are not (the drawing is of another text, or shows more the file does not count), or in more than one way.
 */
export function nestedPlaces(drawn: DrawnText, text: string): NestedPlaces | null {
  const paragraphs = text.split(/[\r\x07]/)
  if (paragraphs.length !== drawn.length) return null
  const parts: NestedPart[] = []
  let start = 0
  for (let index = 0; index < drawn.length; index++) {
    const found = partsOf(drawn[index]!, paragraphs[index]!, start)
    if (!found) return null
    parts.push(...found)
    start += paragraphs[index]!.length + 1
  }
  const lengthOf = (part: NestedPart) => part.end - part.start
  return {
    parts,
    inFile(offset, fields) {
      if (parts.some((part) => offset > part.start && offset < part.end)) return null
      // (one without a drawn length, a page number alone: its fields tell the sides)
      const before = parts.filter((part) => part.end > part.start ? offset >= part.end
        : offset > part.start || (offset === part.start && fields !== undefined && fields >= part.fieldsAfter))
      const at = offset - before.reduce((length, part) => length + lengthOf(part), 0)
      return { offset: at, nested: before.filter((part) => part.inFile === at).length, beside: this.besideAt(at) }
    },
    besideAt: (offset) => parts.filter((part) => part.inFile === offset).length,
    drawn(offset, nested = 0) {
      const beside = parts.filter((part) => part.inFile === offset), at = beside.slice(0, nested)
      const last = at.at(-1), next = beside[at.length]
      return { offset: offset + [...parts.filter((part) => part.inFile < offset), ...at].reduce((length, part) => length + lengthOf(part), 0),
        ...(last && last.start === last.end ? { field: { ordinal: last.fieldsAfter, isAfter: true } } : !last && next && next.start === next.end ? { field: { ordinal: next.fieldsAfter, isAfter: false } } : {}) }
    },
  }
}

/** The parts of one paragraph whose text in the file is `text`, from `base` on; null: see nestedPlaces. */
function partsOf(pieces: DrawnPiece[], text: string, base: number): NestedPart[] | null {
  // plain text and, between two of them, one link with the fields in it or one field (readDrawing)
  const groups: DrawnPiece[][] = []
  pieces.forEach((piece, index) => {
    if (piece.part && index > 0 && pieces[index - 1]!.part) groups.at(-1)!.push(piece)
    else groups.push([piece])
  })
  const textOf = (group: DrawnPiece[]) => group.map((piece) => piece.text).join('')
  /** From a group at a place of the text on: whether its text is counted, for it and each after it. More than one way: 'many'. */
  const ways = new Map<string, boolean[] | 'many' | null>()
  const wayFrom = (index: number, at: number): boolean[] | 'many' | null => {
    if (index === groups.length) return at === text.length ? [] : null
    const key = `${index} ${at}`
    const known = ways.get(key)
    if (known !== undefined) return known
    const group = groups[index]!, own = textOf(group)
    const counted = text.startsWith(own, at) ? wayFrom(index + 1, at + own.length) : null
    // a link without text of its own is a field alone; one without a field may still be left whole (a field the drawing does not tell)
    const left = group[0]!.part && (own !== '' || group.some((piece) => piece.part === 'field')) ? own === '' ? null : wayFrom(index + 1, at) : null
    const way = counted === 'many' || left === 'many' || (counted && left) ? 'many' : counted ? [true, ...counted] : left ? [false, ...left] : null
    ways.set(key, way)
    return way
  }
  const way = wayFrom(0, 0)
  if (!way || way === 'many') return null
  const parts: NestedPart[] = []
  let at = 0
  groups.forEach((group, index) => {
    const after = groups[index + 1]?.[0]
    const isWhole = group[0]!.part && (!way[index] || (textOf(group) === '' && group.some((piece) => piece.part === 'field')))
    if (isWhole) parts.push({ inFile: base + at, start: group[0]!.start, end: after!.start, fieldsBefore: group[0]!.fields, fieldsAfter: after!.fields })
    else for (const piece of group) {
      if (piece.part !== 'field') { at += piece.text.length; continue }
      // a simple field in a link whose text counts
      parts.push({ inFile: base + at, start: piece.start, end: piece.start, fieldsBefore: piece.fields, fieldsAfter: piece.fields + 1 })
    }
  })
  return parts
}
