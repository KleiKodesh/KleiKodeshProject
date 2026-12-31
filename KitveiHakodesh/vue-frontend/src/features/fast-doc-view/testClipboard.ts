import { vi } from 'vitest'

/** What a test's service answers for a selection. */
export const COPIED = { text: 'copied', html: '<p>copied</p>' }

/** The window's clipboard for a test: `writeText` is told the plain text of every write once all it was promised is there, `html` holds the HTML of each. */
export function installTestClipboard(writeText: (text: string) => Promise<void> = async () => {}) {
  const said = new WeakMap<Blob, string>()
  const TextBlob = class extends Blob { constructor(parts: BlobPart[], options?: BlobPropertyBag) { super(parts, options); said.set(this, parts.join('')) } }
  const Item = class { constructor(public data: Record<string, Promise<Blob>>) {} }
  const clipboard = {
    html: [] as string[],
    writeText: vi.fn(writeText),
    write: vi.fn(async ([item]: InstanceType<typeof Item>[]) => {
      const [html, text] = await Promise.all([item!.data['text/html']!, item!.data['text/plain']!])
      await clipboard.writeText(said.get(text)!)
      clipboard.html.push(said.get(html)!)
    }),
  }
  for (const [on, name, value] of [[window, 'Blob', TextBlob], [window, 'ClipboardItem', Item], [navigator, 'clipboard', clipboard]] as const)
    Object.defineProperty(on, name, { configurable: true, value })
  return clipboard
}
