/** A paragraph as a view had it when its file was opened again. `typed`: its text with the letters on their way; `inFile`: without them; the two beside it: null: there was none, undefined: not drawn. `count`: the paragraphs there were. */
export interface ParagraphBefore { block: number; typed: string; inFile: string; before: string | null | undefined; after: string | null | undefined; count: number }
/** Where it is in the file opened again, and what it says there. */
export interface ParagraphNow { block: number; text: string }
/** By the number each had before; null: not known where it is. */
export type ParagraphsNow = ReadonlyMap<number, ParagraphNow | null>

/**
 * That paragraph in the file as it is now, of `count` paragraphs; null: not known. VS Code's edits of a file read again leave the lines that are the same at its start and at its end
 * (modelService.ts _computeEdits): a paragraph of those has its old number, or the number moved by as many as there are more. Not the whole file is compared, but the paragraph and the two
 * beside it: its own text and one beside it the same; or both beside it, in a file of as many paragraphs (its own words were changed).
 */
export async function paragraphNow(was: ParagraphBefore, count: number, textOf: (block: number) => Promise<string | undefined>): Promise<ParagraphNow | null> {
  const textAt = async (block: number) => block < 0 || block >= count ? null : await textOf(block)
  let best: ParagraphNow & { alike: number } | null = null, isOnly = true
  for (const block of new Set([was.block, was.block + count - was.count])) {
    const text = await textAt(block)
    if (typeof text !== 'string') continue
    const beside = [[await textAt(block - 1), was.before], [await textAt(block + 1), was.after]].filter(([now, then]) => then !== undefined && now === then).length
    const isOwn = text === was.typed || text === was.inFile, alike = isOwn && beside > 0 ? 2 + beside : beside === 2 && count === was.count ? 1 : 0
    if (alike === 0 || alike < (best?.alike ?? 0)) continue
    isOnly = alike !== best?.alike
    best = { block, text, alike }
  }
  return isOnly && best ? { block: best.block, text: best.text } : null
}
