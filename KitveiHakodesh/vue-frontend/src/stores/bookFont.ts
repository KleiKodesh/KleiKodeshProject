/**
 * A book's own font choices (the book view toolbar's font dropdown). Each field has the name of
 * the global setting it overrides (settingsStore); an absent field follows that setting.
 */
export const BOOK_FONT_FIELDS = [
  'headerFont',
  'textFont',
  'teamimTextFont',
  'fontSize',
  'fontWeight',
  'linePadding',
  'commentaryHeaderFont',
  'commentaryTextFont',
  'commentaryFontSize',
  'commentaryFontWeight',
  'commentaryLinePadding',
  'linesContentMaxWidth',
] as const

export type BookFontField = (typeof BOOK_FONT_FIELDS)[number]

export interface BookFontOverrides {
  headerFont?: string
  textFont?: string
  teamimTextFont?: string
  fontSize?: number
  fontWeight?: number
  linePadding?: number
  commentaryHeaderFont?: string
  commentaryTextFont?: string
  commentaryFontSize?: number
  commentaryFontWeight?: number
  commentaryLinePadding?: number
  /** Text column width in px; 0 = unlimited. */
  linesContentMaxWidth?: number
}

/**
 * The text column's width as a CSS length (0 = unlimited). The app zoom is taken back out of it
 * (--app-zoom, set on <html>): zooming scales the text, the page's margins stay as they are.
 */
export function readingColumnMaxWidth(px: number): string {
  return px > 0 ? `calc(${px}px / var(--app-zoom, 1))` : 'none'
}

/**
 * The CSS variables (the ones settingsStore.applyCSSVariables sets on <html>) for the fields the
 * book overrides, as an inline style for the book view's root: the variables cascade, so the
 * book's lines and commentaries read the book's values and everything else the global ones.
 */
export function bookFontCssVars(own: BookFontOverrides | undefined): Record<string, string> {
  if (!own) return {}
  const vars: Record<string, string> = {}
  if (own.headerFont != null) vars['--header-font'] = own.headerFont
  if (own.textFont != null) vars['--text-font'] = own.textFont
  if (own.teamimTextFont != null) vars['--teamim-text-font'] = own.teamimTextFont
  if (own.fontSize != null) vars['--font-size'] = `${own.fontSize}%`
  if (own.fontWeight != null) vars['--font-weight'] = String(own.fontWeight)
  if (own.linePadding != null) vars['--line-height'] = String(own.linePadding)
  if (own.commentaryHeaderFont != null) vars['--commentary-header-font'] = own.commentaryHeaderFont
  if (own.commentaryTextFont != null) vars['--commentary-text-font'] = own.commentaryTextFont
  if (own.commentaryFontSize != null) vars['--commentary-font-size'] = `${own.commentaryFontSize}%`
  if (own.commentaryFontWeight != null) vars['--commentary-font-weight'] = String(own.commentaryFontWeight)
  if (own.commentaryLinePadding != null) vars['--commentary-line-height'] = String(own.commentaryLinePadding)
  if (own.linesContentMaxWidth != null)
    vars['--lines-content-max-width'] = readingColumnMaxWidth(own.linesContentMaxWidth)
  return vars
}
