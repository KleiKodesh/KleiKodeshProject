/**
 * Home > Styles, as Word's: the Quick Style gallery of the document (its primary paragraph styles, each drawn in its look; the
 * service reads styles.xml only) and the style of the paragraph the selection starts in (the paragraph's look, read by Home >
 * Paragraph), lit in the gallery. A pick puts the style on every paragraph the selection touches (a caret: its paragraph): one
 * edit, one undo step. Clear Formatting is among the font controls.
 */
import { computed, onScopeDispose, shallowRef, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue'
import { logged } from '@/utils/errorLog'
import type { FastDocViewQuickStyle } from '@/webview-host/notebooksApi'
import type { useFastDocViewEditor } from './useFastDocViewEditor'
import type { FastDocViewParagraph } from './useFastDocViewParagraph'
import { useWhenInputRests } from './useWhenInputRests'

export type FastDocViewStylesEditor = Pick<ReturnType<typeof useFastDocViewEditor>, 'captureFormatTarget' | 'commandInTurn' | 'applyParagraphStyle' | 'createParagraphStyle' | 'updateParagraphStyle' | 'changeOwnStyle' | 'caretFormatHere' | 'selectionOrCaret' | 'selectionTo'>
/** The selection a new style is made from, the format pending at its caret, and the selection to put back when its dialog is cancelled. */
export interface FastDocViewStyleTarget {
  target: ReturnType<FastDocViewStylesEditor['captureFormatTarget']>
  pending: ReturnType<FastDocViewStylesEditor['caretFormatHere']>
  back: ReturnType<FastDocViewStylesEditor['selectionOrCaret']>
}

export interface FastDocViewStyles {
  /** The gallery, in Word's order (empty until read). */
  gallery: ShallowRef<FastDocViewQuickStyle[]>
  /** The gallery entry of the paragraph the selection starts in; null when unknown or not in the gallery. */
  current: ComputedRef<FastDocViewQuickStyle | null>
  /** The style on the paragraphs the selection touches. */
  apply(style: FastDocViewQuickStyle): void
  /** The selection now, for `create` (taken before its dialog gets the focus). */
  captureTarget(): FastDocViewStyleTarget | null
  /** The dialog cancelled: the focus and the selection back in the text. */
  restore(target: FastDocViewStyleTarget | null): void
  /** Word's Create a Style: a style of this name with the look of the target's first text, put on its paragraphs. */
  create(name: string, target: FastDocViewStyleTarget | null): void
  /** Word's Update to Match Selection: the style gets the look of the target's first text, and goes on its paragraphs. */
  update(style: FastDocViewQuickStyle, target: FastDocViewStyleTarget | null): void
  /** The user's own style under a new name. */
  rename(style: FastDocViewQuickStyle, name: string, target: FastDocViewStyleTarget | null): void
  /** The user's own style deleted: its paragraphs become Normal. */
  remove(style: FastDocViewQuickStyle, target: FastDocViewStyleTarget | null): void
}

/** The notebook's own styles: the gallery of a notebook not made yet (NotebookTemplate: Normal, Heading 1-3, Title and Subtitle in its look). */
export const NOTEBOOK_QUICK_STYLES: FastDocViewQuickStyle[] = [
  { id: 'Normal', name: 'Normal', apply: 'Normal', isDefault: true, sizeHalfPoints: 0, bold: false, italic: false, underline: false, allCaps: false, color: null, fontName: null },
  ...[1, 2, 3].map((level): FastDocViewQuickStyle => ({
    id: null, name: `heading ${level}`, apply: `Heading${level}`, isDefault: false, sizeHalfPoints: [56, 44, 36][level - 1] ?? 36,
    bold: true, italic: false, underline: false, allCaps: false, color: null, fontName: 'Heebo',
  })),
  { id: null, name: 'Title', apply: 'Title', isDefault: false, sizeHalfPoints: 64, bold: false, italic: false, underline: false, allCaps: false, color: null, fontName: null },
  { id: null, name: 'Subtitle', apply: 'Subtitle', isDefault: false, sizeHalfPoints: 32, bold: false, italic: false, underline: false, allCaps: false, color: '595959', fontName: null },
]

/** The entry a paragraph of style `styleId` shows lit: by id; a paragraph without a known style is the default's. */
export function galleryEntryOf(gallery: FastDocViewQuickStyle[], styleId: string | null | undefined): FastDocViewQuickStyle | null {
  if (styleId) return gallery.find((style) => style.id === styleId) ?? null
  return gallery.find((style) => style.isDefault) ?? null
}

export function useFastDocViewStyles(options: {
  editor: FastDocViewStylesEditor
  paragraph: Pick<FastDocViewParagraph, 'looks' | 'refresh'>
  /** The editing host: takes the focus back from the new style's dialog. */
  host: Ref<HTMLElement | null>
  /** The document's gallery (the session's), null when unknown. */
  quickStyles: (() => Promise<FastDocViewQuickStyle[] | null>) | undefined
  /** Told when the whole document is drawn again (a style changed, an undo): the gallery may be another. */
  onWholeChange: (listener: () => void) => () => void
}): FastDocViewStyles {
  const { editor, paragraph } = options
  const gallery = shallowRef<FastDocViewQuickStyle[]>([])

  let asked = 0
  async function refresh() {
    if (!options.quickStyles) return
    const ask = ++asked
    try {
      const read = await options.quickStyles()
      if (read && (ask === asked || !gallery.value.length)) gallery.value = read
    } catch (error) {
      logged('fast doc view: style gallery')(error)
    }
  }

  const current = computed(() => paragraph.looks.value ? galleryEntryOf(gallery.value, paragraph.looks.value.styleId) : null)
  // not read yet (the first read came before the notebook was made, or failed): read once a paragraph's look is known
  watch(paragraph.looks, (looks) => { if (looks && !gallery.value.length) void refresh() })
  // a paragraph whose style the gallery does not know by id (a heading the edit or a key just added): the gallery read again
  // (once per style id: a style outside the gallery, e.g. a semi-hidden one, is not asked about again)
  const askedFor = new Set<string>()
  watch(() => paragraph.looks.value?.styleId, (styleId) => {
    if (!styleId || !gallery.value.length || gallery.value.some((style) => style.id === styleId) || askedFor.has(styleId)) return
    askedFor.add(styleId)
    void refresh()
  })

  function apply(style: FastDocViewQuickStyle) {
    editor.commandInTurn(() => {
      editor.applyParagraphStyle(editor.captureFormatTarget(), style.apply)
      // a style the edit added gets its id (the read is queued after the edit)
      if (style.id == null) void refresh()
      paragraph.refresh()
    })
  }

  function create(name: string, from: FastDocViewStyleTarget | null) {
    editor.createParagraphStyle(from?.target ?? null, name, from?.pending ?? null)
    void refresh()      // queued after the edit
    paragraph.refresh()
  }

  function update(style: FastDocViewQuickStyle, from: FastDocViewStyleTarget | null) {
    editor.updateParagraphStyle(from?.target ?? null, style.apply, from?.pending ?? null)
    paragraph.refresh()
  }
  const rename = (style: FastDocViewQuickStyle, name: string, from: FastDocViewStyleTarget | null) => { if (style.id) editor.changeOwnStyle(from?.target ?? null, style.id, name) }
  const remove = (style: FastDocViewQuickStyle, from: FastDocViewStyleTarget | null) => { if (style.id) editor.changeOwnStyle(from?.target ?? null, style.id, null) }
  // a style updated, renamed or deleted, and an undo or redo of it, draw the whole document again; so do other undos (an Enter's):
  // several in a row are one read, after the last
  onScopeDispose(options.onWholeChange(useWhenInputRests(() => void refresh())))

  const captureTarget = (): FastDocViewStyleTarget => ({ target: editor.captureFormatTarget(), pending: editor.caretFormatHere(), back: editor.selectionOrCaret() })
  function restore(from: FastDocViewStyleTarget | null) {
    if (!from) return
    options.host.value?.focus({ preventScroll: true })
    if (from.back) editor.selectionTo(from.back)      // focusing the text alone puts the caret at its start
  }

  void refresh()
  return { gallery, current, apply, captureTarget, restore, create, update, rename, remove }
}

/** Word's built-in names (w:name, case ignored) with their i18n key under fastDocView.stylesGroup.names. */
const BUILT_IN_NAMES: Record<string, string> = {
  normal: 'normal', title: 'title', subtitle: 'subtitle', quote: 'quote', 'intense quote': 'intenseQuote',
  'list paragraph': 'listParagraph', 'no spacing': 'noSpacing',
}

/** A gallery entry's label: a built-in style by its localized name (heading N too), any other by its own w:name. */
export function quickStyleLabel(t: (key: string, values?: Record<string, unknown>) => string, style: FastDocViewQuickStyle): string {
  const name = style.name.toLowerCase()
  const heading = /^heading ([1-9])$/.exec(name)
  if (heading) return t('fastDocView.stylesGroup.names.heading', { level: Number(heading[1]) })
  const key = BUILT_IN_NAMES[name]
  return key ? t(`fastDocView.stylesGroup.names.${key}`) : style.name
}

/** A gallery entry drawn in its look; its size capped at `maxPt` (Word's gallery draws big styles smaller). */
export function quickStyleLook(style: FastDocViewQuickStyle, maxPt: number): Record<string, string> {
  const look: Record<string, string> = {}
  if (style.sizeHalfPoints > 0) look.fontSize = `${Math.min(style.sizeHalfPoints / 2, maxPt)}pt`
  if (style.bold) look.fontWeight = '700'
  if (style.italic) look.fontStyle = 'italic'
  if (style.underline) look.textDecoration = 'underline'
  if (style.allCaps) look.textTransform = 'uppercase'
  if (style.color && /^[0-9A-Fa-f]{6}$/.test(style.color)) look.color = `#${style.color}`
  if (style.fontName) look.fontFamily = `"${style.fontName.replace(/["\\]/g, '')}"`
  return look
}
