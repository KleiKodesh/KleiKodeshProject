/**
 * A write to the clipboard begun at the key, its text and HTML given when the service has answered: `give` resolves once the clipboard holds them; dropped with nothing given, the clipboard stays as it is.
 * Chromium asks for the window's focus when a write begins and not when it ends (clipboard_promise.cc ValidatePreconditions, HandlePromiseWrite): begun only with the answer, a copy
 * was lost when the user had gone to another window meanwhile.
 * One begun must end, or the next paste of it waits for ever: whoever carries the input it is of (the queue, a read, an edit) drops it when that input is over, whichever way; after `give` a drop does nothing.
 */
export interface CopiedContent { text: string; html: string }
export interface ClipboardWriting { give: (text: string, html: string) => Promise<void>; drop: () => void }

/** The copy's name on the clipboard, put there in its own event (VS Code: copyPasteController.ts setCopyMetadata, vscodeClipboardMime). */
export const COPY_ID_TYPE = 'application/x-kitvei-hakodesh-copy'

/**
 * What a copy of ours still being made will have (`content`; null: nothing); null once the clipboard has it. `named`: its name on the clipboard and the text put there beside it, till the clipboard has the rest; null: no letters
 * were there at the key (what is selected is not all drawn, or waits behind keys that may still move it), so nothing was put there: a copy refused, or of nothing, leaves the clipboard as it was (LibreOffice swdtflvr.cxx
 * SwTransferable::Copy: CopyToClipboard only `if (nRet)`; an event answered with no data writes nothing, clipboard_commands.cc DispatchClipboardEvent). `isOthers`: then the clipboard may be another's meanwhile.
 * `before`: what one of ours before it, written while this one is made, put there.
 */
let underWay: { content: Promise<CopiedContent | null>; named: { id: string; text: string } | null; isOthers: boolean; before: string | null } | null = null
/** Another program's line ends. */
const plain = (text: string) => text.replace(/\r\n/g, '\n')
/**
 * What the copy of ours under way will have, for a paste that finds `held` on the clipboard: only while that is still this copy's (another program may have copied since). VS Code keeps the copy under way
 * (copyPasteController.ts CopyPasteController._currentCopyOperation), and a paste waits for it where the clipboard names it (mergeInDataFromCopy: metadata.id is its handle). `id` null: not told
 * (the menu's paste reads the clipboard, which does not show the name): then it is still this copy's while it holds what the event put there. One with nothing there: until the user was elsewhere.
 */
export function copyUnderWay(held: { text: string; html?: string | null; id: string | null }): Promise<CopiedContent | null> | null {
  if (!underWay) return null
  const { content, named, isOthers, before } = underWay, text = plain(held.text)
  const isOurs = !named ? !isOthers : held.id !== null ? held.id === named.id : !held.html && text === plain(named.text)
  return isOurs || (before !== null && text === plain(before)) ? content : null
}
/** Whether a write begun has not ended. */
export const isCopyUnderWay = () => underWay !== null

/** `hostWindow`: the window the text is drawn in, whose clipboard item and blobs these are (every window alike). `data`: the copy event's; `drawn`: the text as it is drawn, there until the service has answered; none, or no event: nothing is put there. */
export function startClipboardWriting(hostWindow: Window, data: DataTransfer | null = null, drawn = ''): ClipboardWriting {
  const realm = hostWindow as unknown as typeof globalThis
  const named = data && drawn ? { id: `${Date.now()}-${Math.random()}`, text: drawn } : null
  if (named) {
    data!.setData(COPY_ID_TYPE, named.id)
    data!.setData('text/plain', named.text)
  }
  let give!: (content: CopiedContent) => void, drop!: (reason: Error) => void
  const content = new Promise<CopiedContent>((resolve, reject) => { give = resolve; drop = reject })
  const textBlob = content.then(({ text }) => new realm.Blob([text], { type: 'text/plain' }))
  const htmlBlob = content.then(({ html }) => new realm.Blob([html], { type: 'text/html' }))
  const written = (async () => hostWindow.navigator.clipboard.write([new realm.ClipboardItem({ 'text/html': htmlBlob, 'text/plain': textBlob })]))()
  // (who waits for `written` is told; a dropped one has nobody)
  for (const one of [textBlob, htmlBlob, written]) one.catch(() => {})
  // (one with nothing to copy leaves what the one before it copies)
  const before = underWay, own = { content: content.catch(() => before?.content ?? null), named, isOthers: false, before: before?.before ?? null }
  underWay = own
  // another program copies when the user is there (maybe: only a paste goes by it)
  const onLeft = () => { own.isOthers = true }
  // a later copy here that is not the editor's: the browser's own of what is selected, or one that put its text in the event. It is the last, so this one writes nothing any more (a cut's text goes all the same)
  let isReplaced = false
  const onCopied = (event: Event) => {
    const types = [...(event as ClipboardEvent).clipboardData?.types ?? []]
    if (event.defaultPrevented ? types.length === 0 || types.includes(COPY_ID_TYPE) : !String(hostWindow.getSelection() ?? '')) return
    own.isOthers = isReplaced = true
    drop(new Error('another copy was made since'))
  }
  hostWindow.addEventListener('blur', onLeft)
  for (const type of ['copy', 'cut']) hostWindow.addEventListener(type, onCopied)
  void Promise.allSettled([own.content, written]).then(async ([, isWritten]) => {
    hostWindow.removeEventListener('blur', onLeft)
    for (const type of ['copy', 'cut']) hostWindow.removeEventListener(type, onCopied)
    if (underWay === own) underWay = null
    else if (underWay && isWritten.status === 'fulfilled') underWay.before = (await content).text
  })
  return { give: (text, html) => { give({ text, html }); return isReplaced ? Promise.resolve() : written }, drop: () => drop(new Error('nothing was copied')) }
}

/**
 * A copy the menu asks for, made in the browser's copy event, where it can put its name on the clipboard, as VS Code's commands do (clipboard.ts registerExecCommandImpl: execCommand('copy'), for a cut too).
 * `beforecopy` answered: the command is there with nothing selected in the drawing too (clipboard_commands.cc ClipboardCommands::EnabledCopy). `make` with null: the browser gave no event.
 */
export function inCopyEvent<T>(hostWindow: Window, make: (data: DataTransfer | null) => T): T {
  const { document } = hostWindow
  let made: { value: T } | null = null
  const onBefore = (event: Event) => event.preventDefault()
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault()
    event.stopImmediatePropagation()
    made ??= { value: make(event.clipboardData) }
  }
  document.addEventListener('beforecopy', onBefore, { capture: true })
  document.addEventListener('copy', onCopy, { capture: true })
  try { document.execCommand?.('copy') } finally {
    document.removeEventListener('beforecopy', onBefore, { capture: true })
    document.removeEventListener('copy', onCopy, { capture: true })
  }
  return (made as { value: T } | null ?? { value: make(null) }).value
}

/** Letters copied as they are drawn, when the editor does not model where they stand: their text alone, as HTML too. */
export const plainLettersHtml = (text: string): string =>
  `<span style="white-space:pre-wrap">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</span>`
