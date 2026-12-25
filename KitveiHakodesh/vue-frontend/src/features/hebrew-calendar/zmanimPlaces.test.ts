// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { dayTimedZmanim, type Place } from './zmanimPlaces'

describe('a place below sea level', () => {
  it('has a sunset from its height: the level horizon', () => {
    const tiberias = { id: 100, lat: 32.79396, lng: 35.53152, elevation: -39, tzid: 'Asia/Jerusalem', monthlyTemperatureC: 'standard' } as unknown as Place
    const day = dayTimedZmanim(tiberias, new Date(2026, 11, 25))
    expect(day.sunsetElevated).not.toBeNull()
    expect(day.sunsetElevated).toEqual(day.sunset)
    expect(day.sunriseElevated).toEqual(day.sunrise)
  })
})
