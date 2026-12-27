import { describe, expect, it } from 'vitest'
import { inTimeSlots } from './timeSlots'

const row = (id: string, ms: number | null) => ({ id, ms })
const order = (lines: ReturnType<typeof row>[], events: ReturnType<typeof row>[]) => inTimeSlots(lines, events).map((r) => r.id)

describe('inTimeSlots', () => {
  const day = [row('dawn', 10), row('noon', 50), row('sunset', 80), row('nightfall', 90)]
  it('each event stands at its own time, the events themselves in time order', () => {
    expect(order(day, [row('rt', 120), row('candles', 70), row('end', 95)]))
      .toEqual(['dawn', 'noon', 'candles', 'sunset', 'nightfall', 'end', 'rt'])
  })
  it('an event at the same moment follows the line; one before the day opens it; one without a time goes first', () => {
    expect(order(day, [row('same', 80), row('early', 5), row('none', null)]))
      .toEqual(['none', 'early', 'dawn', 'noon', 'sunset', 'same', 'nightfall'])
  })
  it('lines keep their own order, with or without a time', () => {
    expect(order([row('b', 20), row('a', 10), row('missing', null), row('c', 30)], [row('e', 25)]))
      .toEqual(['b', 'a', 'missing', 'e', 'c'])
    // A line listed late although it is early (alot after misheyakir, bein hashmashot after nightfall) moves nothing.
    expect(order([row('noon', 50), row('night', 90), row('early', 60)], [row('e', 80)])).toEqual(['noon', 'e', 'night', 'early'])
  })
})
