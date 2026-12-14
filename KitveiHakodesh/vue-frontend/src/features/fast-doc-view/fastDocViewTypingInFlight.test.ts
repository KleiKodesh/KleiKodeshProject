import { describe, expect, it, vi } from 'vitest'
import { FastDocViewTypingInFlight, characterStep, moveOverDrawnRows } from './fastDocViewTypingInFlight'

describe('typing in flight', () => {
  it('an Enter above it moves it; landing removes it where it moved (by identity)', () => {
    const flights = new FastDocViewTypingInFlight()
    const flight = flights.send(10, 'שו')
    flights.spliced(3, 3, 4)          // an Enter in block 3
    expect(flights.textOf(10)).toBeUndefined()
    expect(flights.textOf(11)).toBe('שו')
    flights.landed(flight)
    expect(flights.size).toBe(0)
    expect(flights.textOf(11)).toBeUndefined()
  })

  it('a join above it moves it back; a splice over its block drops it', () => {
    const flights = new FastDocViewTypingInFlight()
    flights.send(10, 'א')
    flights.spliced(4, 5, 4)
    expect(flights.textOf(9)).toBe('א')
    flights.spliced(9, 9, 10)
    expect(flights.size).toBe(0)
  })

  it('a newer send replaces the older; the older landing late leaves the newer', () => {
    const flights = new FastDocViewTypingInFlight()
    const older = flights.send(2, 'אב')
    flights.send(2, 'אבג')
    flights.landed(older)
    expect(flights.textOf(2)).toBe('אבג')
  })

  // 950db2772: a Pages relayout drew block 10 from the copy ('') while 'שו' was on its way; the page knew '' and typed
  // the next key on top of it. The paragraph's known text is the flight's until it lands: the drawing ('') differs, so
  // the key is not typed into the page (drawnTextKnown -> null -> the model path)
  it('a relayout that lost the in-flight typing: the known text is the flight, not the stale drawing', () => {
    const flights = new FastDocViewTypingInFlight()
    flights.send(10, 'שו')
    const sessionText = ''           // the service has not applied it yet
    const known = flights.textOf(10) ?? sessionText
    const drawn = ''                 // the relayout drew the copy
    expect(known === drawn).toBe(false)
  })

  it('a whole redraw drops the flights in it', () => {
    const flights = new FastDocViewTypingInFlight()
    flights.send(1, 'א'); flights.send(7, 'ב')
    flights.redrawn(0, 5)
    expect(flights.textOf(1)).toBeUndefined()
    expect(flights.textOf(7)).toBe('ב')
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
  it('the text in flight is the text stepped over', () => {
    const flights = new FastDocViewTypingInFlight()
    flights.send(0, 'אבג')
    const step = characterStep({ block: 0, offset: 3 }, false, (b) => flights.textOf(b) ?? '', 1)
    expect(step).toEqual({ block: 0, offset: 2 })
  })
})

describe('moveOverDrawnRows (a queued row / line move)', () => {
  const steps = () => ({ domMove: vi.fn(), setModel: vi.fn(), caretSoon: vi.fn(), gaveUp: vi.fn() })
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
  it('its row never drawn (a hidden window): no move, the model caret kept and placed again later', async () => {
    const s = steps()
    await moveOverDrawnRows({ ...s, from: { block: 4, offset: 1 }, atModel: false, placeAt: async () => false })
    expect(s.domMove).not.toHaveBeenCalled()
    expect(s.setModel).toHaveBeenCalledWith({ block: 4, offset: 1 })
    expect(s.caretSoon).toHaveBeenCalledWith({ block: 4, offset: 1 })
    expect(s.gaveUp).toHaveBeenCalledOnce()
  })
})
