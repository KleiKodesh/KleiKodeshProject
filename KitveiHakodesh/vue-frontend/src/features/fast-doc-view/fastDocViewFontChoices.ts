/** Home > Font's choices, as Word's: the usual sizes, the standard text colours, the highlight colours, the underline styles. */
import type { FastDocViewHighlight, FastDocViewUnderlineStyle } from '@/webview-host/notebooksApi'
import type { SwatchChoice } from './FastDocViewSwatchGrid.vue'

/** Word's font size list. */
export const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]

/** Word's standard colours (its palette's bottom row) plus greys. */
export const TEXT_COLORS: [string, string][] = [
  ['C00000', 'darkRed'], ['FF0000', 'red'], ['FFC000', 'orange'], ['FFFF00', 'yellow'], ['92D050', 'lightGreen'], ['00B050', 'green'],
  ['00B0F0', 'lightBlue'], ['0070C0', 'blue'], ['002060', 'darkBlue'], ['7030A0', 'purple'], ['808080', 'gray'], ['000000', 'black'],
]

export const HIGHLIGHT_CSS: Partial<Record<FastDocViewHighlight, string>> = {
  yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', magenta: '#FF00FF', blue: '#0000FF', red: '#FF0000',
  darkYellow: '#808000', lightGray: '#C0C0C0',
}

/** Word's Home > Font underline menu, in its order. */
export const UNDERLINE_STYLES: readonly FastDocViewUnderlineStyle[] = ['single', 'double', 'thick', 'dotted', 'dash', 'dotDash', 'dotDotDash', 'wave', 'words']

type Translate = (key: string) => string

export function colorChoices(t: Translate): SwatchChoice[] {
  return [
    { value: 'auto', css: null, label: t('fastDocView.formatBar.automatic') },
    ...TEXT_COLORS.map(([value, name]) => ({ value, css: `#${value}`, label: t(`fastDocView.formatBar.colors.${name}`) })),
  ]
}

export function highlightChoices(t: Translate): SwatchChoice[] {
  return [
    { value: 'none', css: null, label: t('fastDocView.formatBar.noHighlight') },
    ...Object.entries(HIGHLIGHT_CSS).map(([value, css]) => ({ value, css, label: t(`fastDocView.formatBar.highlights.${value}`) })),
  ]
}

/**
 * LibreOffice's Grow / Shrink Font from `points` (sw/source/uibase/shells/txtattr.cxx FN_GROW_FONT_SIZE; FastDocView DocxRunFormat.GrowHalfPoints, the same rule):
 * 2 pt a step, from 2 to 1000. Used at a caret, where the step becomes the size the text typed next gets.
 */
export function grownFontSize(points: number, steps: number): number {
  return Math.min(Math.max(points + 2 * steps, 2), 1000)
}
