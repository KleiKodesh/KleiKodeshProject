/**
 * What read aloud leaves out, and the text it speaks once that is gone.
 *
 * The line keeps its FULL text alongside the spoken one, and a map from each spoken
 * character back to its place in the full text: the highlight finds the word by counting
 * letters in the rendered row, which still shows everything that was skipped.
 */

import { INLINE_NOTE_BODY_SELECTOR, markerBeforeBody } from '@/features/book-view/lines/lineNotes'

export interface ReadAloudSkipOptions {
  /**
   * Source references: inline links (Zayit's מראי מקום, any other link in the text), and a
   * reference written in parentheses - a book name then chapter / verse numbers, (ישעיה ס"ג ט').
   */
  links: boolean
  /** Everything in round brackets ( ). */
  parentheses: boolean
  /** Everything in square brackets [ ]. */
  squareBrackets: boolean
  /** Words of a single letter - section numbering and the like. */
  singleLetterWords: boolean
  /** Heading lines - chapter and section titles. */
  headings: boolean
}

export const DEFAULT_SKIP_OPTIONS: ReadAloudSkipOptions = {
  links: true,
  parentheses: false,
  squareBrackets: false,
  singleLetterWords: false,
  headings: false,
}

export const SKIP_OPTION_KEYS = Object.keys(DEFAULT_SKIP_OPTIONS) as (keyof ReadAloudSkipOptions)[]

export interface ReadAloudText {
  /** The line's whole plain text, as the row shows it. */
  full: string
  /** What is spoken. */
  spoken: string
  /** spoken[i] is full[toFull[i]]; one extra entry maps the end. */
  toFull: number[]
  /** The line is a heading (chapter / section title). */
  heading?: boolean
}

const htmlParser = new DOMParser()

/** A word of one letter (vowel points and cantillation riding on it count with it). */
const SINGLE_LETTER_WORD = /(?<![\p{L}\p{M}'"״׳])\p{L}\p{M}*(?![\p{L}\p{M}'"״׳])/gu

function maskMatches(text: string, keep: boolean[], pattern: RegExp) {
  for (const match of text.matchAll(pattern)) {
    for (let i = match.index!; i < match.index! + match[0].length; i++) keep[i] = false
  }
}

/**
 * A source reference in parentheses: opens with a word, ends with Hebrew numbers written
 * with geresh / gershayim - (בראשית י"ב כ'), (תהלים צ"א ט"ו). (ר"ל) or (עי' לעיל) are not.
 */
const SOURCE_IN_PARENTHESES = /\([א-ת][^()]*?(?:\s[א-ת]{0,3}['"׳״][א-ת]?)+\s*\)/g

function build(full: string, keep: boolean[], options: ReadAloudSkipOptions | null): ReadAloudText {
  if (options?.links) maskMatches(full, keep, SOURCE_IN_PARENTHESES)
  if (options?.parentheses) maskMatches(full, keep, /\([^()]*\)/g)
  if (options?.squareBrackets) maskMatches(full, keep, /\[[^[\]]*\]/g)
  if (options?.singleLetterWords) maskMatches(full, keep, SINGLE_LETTER_WORD)
  let spoken = ''
  const toFull: number[] = []
  for (let i = 0; i < full.length; i++) {
    if (!keep[i]) continue
    spoken += full[i]
    toFull.push(i)
  }
  toFull.push(full.length)
  return { full, spoken, toFull }
}

/**
 * FastDocView's web-archive text: the nearest element with data-wa-hidden says "hidden" (its
 * room kept, its text not shown) or "visible" (shown again inside a hidden one).
 */
function isHiddenByArchive(element: Element | null | undefined): boolean {
  return element?.closest('[data-wa-hidden]')?.getAttribute('data-wa-hidden') === 'hidden'
}

/** A line's HTML as read-aloud text. `options` null = skip nothing (note markers, ruby guides and hidden text are never read). */
export function readAloudTextOfLine(html: string, options: ReadAloudSkipOptions | null): ReadAloudText {
  const body = htmlParser.parseFromString(html, 'text/html').body
  let full = ''
  const keep: boolean[] = []
  let heading = false
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    // Note markers (superscript numbers and letters) are never read; nor what a document
    // view does not show as text: a ruby's phonetic guide, text a web archive hides.
    // Nor a note text stored in the line, which the book view hides behind its marker.
    const noteBody = parent?.closest(INLINE_NOTE_BODY_SELECTOR)
    const skipped =
      !!parent?.closest('sup') ||
      (!!noteBody && !!markerBeforeBody(noteBody, body)) ||
      !!parent?.closest('rt,rp') ||
      isHiddenByArchive(parent) ||
      (!!options &&
        ((options.links && !!parent?.closest('a')) ||
          (options.headings && !!parent?.closest('h1,h2,h3,h4,h5,h6'))))
    const data = (node as Text).data
    if (data.trim() && parent?.closest('h1,h2,h3,h4,h5,h6')) heading = true
    full += data
    for (let i = 0; i < data.length; i++) keep.push(!skipped)
  }
  return { ...build(full, keep, options), heading }
}

/** Selected text (already plain) as read-aloud text. */
export function readAloudTextOfPlain(text: string, options: ReadAloudSkipOptions | null): ReadAloudText {
  return build(text, new Array<boolean>(text.length).fill(true), options)
}
