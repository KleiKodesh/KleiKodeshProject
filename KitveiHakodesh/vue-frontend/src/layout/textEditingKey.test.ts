// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isTextEditingKey } from './textEditingKey'

/** Ctrl+B is bold in an edited document and the reading toolbar's everywhere else: one of the two, never both. */
const CTRL_B = ['doc.format.bold', 'view.toolbar']
const target = (html: string) => {
  document.body.innerHTML = html
  return document.querySelector('i')
}

describe('isTextEditingKey', () => {
  it.each([
    ['the continuous view', '<div class="fast-doc-view"><div class="fast-doc-view-scroller" contenteditable="true"><p><i></i></p></div></div>', true],
    ['the Pages view', '<div class="fast-doc-view"><div class="paged-view" contenteditable="true"><p><i></i></p></div></div>', true],
    ["a note's editor", '<div class="inline-note"><div class="inline-note-text" contenteditable="true"><p><i></i></p></div></div>', true],
    ["a new notebook's first page", '<div class="notebook-draft" contenteditable="true"><p><i></i></p></div>', true],
    ['a document read', '<div class="fast-doc-view"><div class="fast-doc-view-scroller"><p><i></i></p></div></div>', false],
    ['a page read', '<div class="fast-doc-view"><div class="paged-view"><p><i></i></p></div></div>', false],
    ['another field', '<div contenteditable="true"><i></i></div>', false],
  ])('Ctrl+B in %s', (_where, html, isEditors) => {
    expect(isTextEditingKey(target(html), CTRL_B)).toBe(isEditors)
  })

  it('a key the first page does not take is the app\'s', () => {
    expect(isTextEditingKey(target('<div class="notebook-draft" contenteditable="true"><i></i></div>'), ['doc.para.justify', 'doc.notes'])).toBe(false)
  })
})
