/**
 * A write to the clipboard begun at the key, its text and HTML given when the service has answered: `give` resolves once the clipboard holds them; dropped with nothing given, the clipboard stays as it is.
 * Chromium asks for the window's focus when a write begins and not when it ends (clipboard_promise.cc ValidatePreconditions, HandlePromiseWrite): begun only with the answer, a copy
 * was lost when the user had gone to another window meanwhile.
 */
export interface CopiedContent { text: string; html: string }
export interface ClipboardWriting { give: (text: string, html: string) => Promise<void>; drop: () => void }

/**
 * What a copy of ours still being made will have (null: nothing); null once the clipboard has it. A paste pressed before that waits for it, whatever editor or window of ours it is in: VS Code keeps the copy
 * under way (copyPasteController.ts CopyPasteController._currentCopyOperation), and its paste waits for that one (mergeInDataFromCopy).
 */
let underWay: Promise<CopiedContent | null> | null = null
export const copyUnderWay = (): Promise<CopiedContent | null> | null => underWay

/** `hostWindow`: the window the text is drawn in, whose clipboard item and blobs these are (every window alike). */
export function startClipboardWriting(hostWindow: Window): ClipboardWriting {
  const realm = hostWindow as unknown as typeof globalThis
  let give!: (content: CopiedContent) => void, drop!: (reason: Error) => void
  const content = new Promise<CopiedContent>((resolve, reject) => { give = resolve; drop = reject })
  const textBlob = content.then(({ text }) => new realm.Blob([text], { type: 'text/plain' }))
  const htmlBlob = content.then(({ html }) => new realm.Blob([html], { type: 'text/html' }))
  const written = (async () => hostWindow.navigator.clipboard.write([new realm.ClipboardItem({ 'text/html': htmlBlob, 'text/plain': textBlob })]))()
  // (who waits for `written` is told; a dropped one has nobody)
  for (const one of [textBlob, htmlBlob, written]) one.catch(() => {})
  // (one with nothing to copy leaves what the one before it copies)
  const before = underWay, copied: Promise<CopiedContent | null> = content.catch(() => before)
  underWay = copied
  void Promise.allSettled([copied, written]).then(() => { if (underWay === copied) underWay = null })
  return { give: (text, html) => { give({ text, html }); return written }, drop: () => drop(new Error('nothing was copied')) }
}

/** Letters copied as they are drawn, when the editor does not model where they stand: their text alone, as HTML too. */
export const plainLettersHtml = (text: string): string =>
  `<span style="white-space:pre-wrap">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</span>`
