import { describe, expect, it, vi } from 'vitest'
import { FastDocViewTypingInFlight, characterStep, drawnTextMatch, moveOverDrawnRows } from './fastDocViewTypingInFlight'

describe('typing in flight', () => {
  it('the paragraph without what is on its way: before the first of them, till the last lands', () => {
    const flights = new FastDocViewTypingInFlight()
    flights.send(1, 'aQ', 'a')
    const last = flights.send(1, 'aQR', 'aQ')
    expect([flights.textWithout(1), flights.textWithout(2)]).toEqual(['a', undefined])
    flights.landed(last)
    expect(flights.textWithout(1)).toBeUndefined()
  })

  it('an Enter above it moves it; landing removes it where it moved (by identity)', () => {
    const flights = new FastDocViewTypingInFlight()
    const flight = flights.send(10, 'שו', '')
    flights.spliced(3, 3, 4, true)          // this view's Enter in block 3
    expect(flights.stateOf(10)).toBeUndefined()
    expect(flights.stateOf(11)).toBe('שו')
    flights.landed(flight)
    expect(flights.size).toBe(0)
    expect(flights.stateOf(11)).toBeUndefined()
  })

  it("a join above it moves it back; this view's own splice over its block drops it", () => {
    const flights = new FastDocViewTypingInFlight()
    flights.send(10, 'א', '')
    flights.spliced(4, 5, 4, true)
    expect(flights.stateOf(9)).toBe('א')
    flights.spliced(9, 9, 10, true)
    expect(flights.size).toBe(0)
  })

  it('a newer send replaces the older; the older landing late leaves the newer', () => {
    const flights = new FastDocViewTypingInFlight()
    const older = flights.send(2, 'אב', '')
    flights.send(2, 'אבג', '')
    flights.landed(older)
    expect(flights.stateOf(2)).toBe('אבג')
  })

  it("another window's splice over its block: kept as unknown until it lands, keys to the model meanwhile", () => {
    const flights = new FastDocViewTypingInFlight()
    const flight = flights.send(5, 'שלום', '')
    flights.spliced(5, 5, 5, false)         // another view's same-count change of block 5
    expect(flights.stateOf(5)).toBe('unknown')
    // the drawing shows the other view's text, the session's too - still not typed on: the model decides
    expect(drawnTextMatch(flights.stateOf(5), 'שלוםX', 'שלוםX')).toBeNull()
    flights.landed(flight)
    expect(flights.stateOf(5)).toBeUndefined()
    expect(drawnTextMatch(flights.stateOf(5), 'שלוםX', 'שלוםX')).toBe('שלוםX')
  })

  it('a whole-content change (reopened, replaced) or a redraw from the file: every flight unknown until it lands', () => {
    const flights = new FastDocViewTypingInFlight()
    const first = flights.send(1, 'א', ''); flights.send(7, 'ב', '')
    flights.allUnknown()
    expect(flights.stateOf(1)).toBe('unknown')
    expect(flights.stateOf(7)).toBe('unknown')
    flights.landed(first)
    expect(flights.size).toBe(1)
  })

  it('the view going clears every flight', () => {
    const flights = new FastDocViewTypingInFlight()
    flights.send(1, 'א', ''); flights.send(2, 'ב', '')
    flights.clear()
    expect(flights.size).toBe(0)
  })
})

describe('drawnTextMatch (the text the drawing can be typed on)', () => {
  // 950db2772: a Pages relayout drew block 10 from the copy ('') while 'שו' was on its way; the session still says ''
  it('a relayout that lost the in-flight typing: not typed on (the model path)', () => {
    expect(drawnTextMatch('שו', '', '')).toBeNull()
  })
  it('the drawing shows the flight: typed on, from the flight', () => {
    expect(drawnTextMatch('שו', '', 'שו')).toBe('שו')
  })
  it('no flight: the session text, only when the drawing shows it', () => {
    expect(drawnTextMatch(undefined, 'אב', 'אב')).toBe('אב')
    expect(drawnTextMatch(undefined, 'אב', 'א')).toBeNull()
    expect(drawnTextMatch(undefined, undefined, 'א')).toBeNull()
    expect(drawnTextMatch(undefined, 'א', null)).toBeNull()
  })
})

describe('characterStep (MoveOperations.leftPosition / rightPosition)', () => {
  const texts = ['אב', 'שָׁבֶּ', '']
  const textOf = (block: number) => texts[block]
  it('steps over a whole pointed letter', () => {
    expect(characterStep({ block: 1, offset: 6 }, false, textOf, 3)).toEqual({ block: 1, offset: 3 })
    expect(characterStep({ block: 1, offset: 0 }, true, textOf, 3)).toEqual({ block: 1, offset: 3 })
  })
  it('crosses paragraph edges, stays at the document edges', () => {
    expect(characterStep({ block: 1, offset: 0 }, false, textOf, 3)).toEqual({ block: 0, offset: 2 })
    expect(characterStep({ block: 0, offset: 2 }, true, textOf, 3)).toEqual({ block: 1, offset: 0 })
    expect(characterStep({ block: 0, offset: 0 }, false, textOf, 3)).toEqual({ block: 0, offset: 0 })
    expect(characterStep({ block: 2, offset: 0 }, true, textOf, 3)).toEqual({ block: 2, offset: 0 })
  })
  it('a neighbour not known: null (the drawn rows decide)', () => {
    expect(characterStep({ block: 1, offset: 0 }, false, (b) => b === 1 ? 'א' : undefined, 3)).toBeNull()
  })
  it('the text in flight is the text stepped over, not the session text', () => {
    const flights = new FastDocViewTypingInFlight()
    // the session still has a pointed shin alone; the flight added a bet after it
    const session = ['שָׁ']
    flights.send(0, 'שָׁב', '')
    const textOf = (b: number) => { const f = flights.stateOf(b); return f === 'unknown' ? undefined : f ?? session[b] }
    expect(characterStep({ block: 0, offset: 4 }, false, textOf, 1)).toEqual({ block: 0, offset: 3 })
    expect(characterStep({ block: 0, offset: 3 }, false, textOf, 1)).toEqual({ block: 0, offset: 0 })
  })
})

describe('moveOverDrawnRows (a queued row / line move)', () => {
  const steps = () => ({ domMove: vi.fn(), setModel: vi.fn(), caretSoon: vi.fn(), isMoved: () => false, gaveUp: vi.fn() })
  it('the drawn caret at the model: moved at once', async () => {
    const s = steps(); const placeAt = vi.fn()
    await moveOverDrawnRows({ ...s, from: { block: 1, offset: 2 }, atModel: true, placeAt })
    expect(s.domMove).toHaveBeenCalledOnce(); expect(placeAt).not.toHaveBeenCalled()
  })
  it('elsewhere: placed at the model first, then moved', async () => {
    const s = steps(); const order: string[] = []
    s.domMove.mockImplementation(() => order.push('move'))
    await moveOverDrawnRows({ ...s, from: { block: 1, offset: 2 }, atModel: false, placeAt: async () => { order.push('place'); return true } })
    expect(order).toEqual(['place', 'move'])
  })
  it('the user moved the caret while it was being placed: nothing more', async () => {
    for (const isPlaced of [false, true]) {
      const s = steps()
      await moveOverDrawnRows({ ...s, isMoved: () => true, from: { block: 4, offset: 1 }, atModel: false, placeAt: async () => isPlaced })
      for (const step of [s.domMove, s.setModel, s.caretSoon, s.gaveUp]) expect(step).not.toHaveBeenCalled()
    }
  })
  it('its row never drawn (a hidden window): no move, the model caret kept and placed again later', async () => {
    const s = steps()
    await moveOverDrawnRows({ ...s, from: { block: 4, offset: 1 }, atModel: false, placeAt: async () => false })
    expect(s.domMove).not.toHaveBeenCalled()
    expect(s.setModel).toHaveBeenCalledWith({ block: 4, offset: 1 })
    expect(s.caretSoon).toHaveBeenCalledWith({ block: 4, offset: 1 })
    expect(s.gaveUp).toHaveBeenCalledOnce()
  })
})
