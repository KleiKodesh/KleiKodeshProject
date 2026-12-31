import { describe, it, expect } from 'vitest'
import {
  keysToCollapse,
  widthOf,
  TOOLBAR_OVERFLOW_ORDER,
  TOOLBAR_OVERFLOW_ORDER_WITH_SCAN,
  type ToolbarOverflowKey,
} from './useBookViewToolbarOverflow'

/**
 * The toolbar's fit arithmetic.
 *
 * These exist because it failed in a way review could not see and only the screen could:
 * comparing a floored button COUNT against a cost carrying the separators' fraction threw
 * away up to a whole button, so a second control collapsed alongside the first. The
 * boundary cases below pin exactly how much has to go at each width.
 */

const BUTTON = 28
const ALL = [...TOOLBAR_OVERFLOW_ORDER] as ToolbarOverflowKey[]

/** Room a toolbar needs for `pinned` button-widths plus every collapsible control. */
function roomForEverything(pinned: number) {
  return (pinned + widthsOf(ALL)) * BUTTON
}

/** What a set of controls costs, in button-widths, straight from the rule under test. */
function widthsOf(keys: readonly ToolbarOverflowKey[]) {
  return keys.reduce((sum, key) => sum + widthOf(key), 0)
}

describe('collapse order', () => {
  it('is the order the product fixed, worst-first', () => {
    expect(ALL).toEqual([
      'versions',
      'word-link-markers',
      'book-info',
      'export-to-word',
      'print',
      'read-aloud',
      'hebrewbooks-editions',
      'related-books',
      'clean-text',
      'font-settings',
      'pages-text-layout',
      'pages-paper',
      'pages-fit',
      'lines-layout',
      'pages-view',
      'zoom',
      'page-box',
      'side-commentaries',
      'bottom-commentary',
      'search',
      'section-jump',
      'line-step',
      'toc',
    ])
  })
})

describe('collapse order of a book with a scan on the computer', () => {
  it('keeps the editions button until just before the commentary panels, and loses no control', () => {
    const order = TOOLBAR_OVERFLOW_ORDER_WITH_SCAN
    expect(order[order.indexOf('hebrewbooks-editions') + 1]).toBe('side-commentaries')
    expect(order.filter((k) => k !== 'hebrewbooks-editions')).toEqual(ALL.filter((k) => k !== 'hebrewbooks-editions'))
    expect(order).toHaveLength(ALL.length)
  })
})

describe('widthOf', () => {
  // as TOOLBAR_ITEMS draws them: the pairs two buttons, zoom its two buttons and the 53px percentage box, the page box 78px, the split editions button its 20px chevron half
  const WIDE: Partial<Record<ToolbarOverflowKey, number>> = {
    'side-commentaries': 2, 'line-step': 2, 'section-jump': 2, 'pages-paper': 2,
    'zoom': 2 + 53 / BUTTON, 'page-box': 78 / BUTTON, 'hebrewbooks-editions': 1 + 20 / BUTTON,
  }

  it('charges each wide control its drawn width', () => {
    for (const [key, width] of Object.entries(WIDE)) expect(widthOf(key as ToolbarOverflowKey)).toBeCloseTo(width!, 6)
  })

  it('charges every other control one button', () => {
    for (const key of ALL.filter((k) => !(k in WIDE))) expect(widthOf(key)).toBe(1)
  })
})

describe('keysToCollapse', () => {
  const PINNED = 8

  it('collapses nothing when everything fits exactly', () => {
    expect(keysToCollapse(roomForEverything(PINNED), PINNED, ALL)).toEqual([])
  })

  it('collapses nothing on a toolbar with room to spare', () => {
    expect(keysToCollapse(roomForEverything(PINNED) + 200, PINNED, ALL)).toEqual([])
  })

  it('assumes everything fits before it has been measured', () => {
    expect(keysToCollapse(0, PINNED, ALL)).toEqual([])
  })

  // The regression this file exists for. The more button is anchored outside the flex flow
  // and its room comes out of the toolbar's padding, so the length passed in here is already
  // net of it and one button of deficit costs exactly one control. While the button was laid
  // out in the row and charged a slot on first collapse, the control that collapsed freed a
  // button and the more button took it straight back - the deficit never moved and a second
  // control went with it.
  it('collapses exactly one control when the toolbar is one button short', () => {
    const room = roomForEverything(PINNED) - BUTTON
    expect(keysToCollapse(room, PINNED, ALL)).toEqual(['versions'])
  })

  it('collapses one control for a toolbar barely short of fitting', () => {
    const room = roomForEverything(PINNED) - 1
    expect(keysToCollapse(room, PINNED, ALL)).toEqual(['versions'])
  })

  it('takes the next control only when one is no longer enough', () => {
    const room = roomForEverything(PINNED) - 2 * BUTTON
    expect(keysToCollapse(room, PINNED, ALL)).toEqual(['versions', 'word-link-markers'])
  })

  it('adds one control per button of deficit', () => {
    const full = roomForEverything(PINNED)
    expect(keysToCollapse(full - 3 * BUTTON, PINNED, ALL)).toEqual([
      'versions',
      'word-link-markers',
      'book-info',
    ])
  })

  it('counts zoom as its whole width (two buttons and the percentage box)', () => {
    // Versions, export and read aloud free one each; zoom's ~3.9 buttons clear the other three, so the editions list stays.
    // Were zoom counted as one, the editions list would have to go too.
    const present: ToolbarOverflowKey[] = ['versions', 'export-to-word', 'read-aloud', 'hebrewbooks-editions', 'zoom']
    const room = (PINNED + widthsOf(present)) * BUTTON - 6 * BUTTON
    expect(keysToCollapse(room, PINNED, present)).toEqual(['versions', 'export-to-word', 'read-aloud', 'zoom'])
  })

  it('holds a collapsed control collapsed until there is real room again', () => {
    // Room came back, but only just: a control that is already collapsed stays collapsed
    // until the surplus clears the hysteresis margin, so a pane parked on the boundary does
    // not flip it in and out.
    const barelyBack = roomForEverything(PINNED)
    expect(keysToCollapse(barelyBack, PINNED, ALL, ['versions'])).toEqual([
      'versions',
    ])
  })

  it('lets a collapsed control back once the room clears the margin', () => {
    const clearlyBack = roomForEverything(PINNED) + BUTTON
    expect(keysToCollapse(clearlyBack, PINNED, ALL, ['versions'])).toEqual([])
  })

  it('collapses without delay in the other direction', () => {
    // Only coming back is damped. A control that no longer fits goes now - a button left
    // overflowing the pane for a few pixels of resize would be the bug, not the fix.
    const short = roomForEverything(PINNED) - BUTTON
    expect(keysToCollapse(short, PINNED, ALL, [])).toEqual(['versions'])
  })

  it('never collapses more than what is present', () => {
    const present: ToolbarOverflowKey[] = ['export-to-word', 'read-aloud']
    expect(keysToCollapse(1, PINNED, present)).toEqual(present)
  })

  it('leaves a book without the read-aloud control unaffected by its absence', () => {
    // A system without speech renders no read-aloud button, so the control after it in the
    // order is the second concession rather than the third.
    const present: ToolbarOverflowKey[] = ['versions', 'export-to-word', 'zoom']
    const room = (PINNED + widthsOf(present)) * BUTTON - 2 * BUTTON
    expect(keysToCollapse(room, PINNED, present)).toEqual(['versions', 'export-to-word'])
  })
})
