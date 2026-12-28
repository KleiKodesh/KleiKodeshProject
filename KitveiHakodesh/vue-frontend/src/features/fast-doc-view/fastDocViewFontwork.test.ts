import { describe, expect, it } from 'vitest'
import { fitFactor, movedAlongNormals, parsePolyline, pointsAlong, simplified, tracedEdges } from '../../../../FastDocView/paged-view/src/fontwork'

describe('fontwork', () => {
  it('reads the outline the library writes', () => {
    expect(parsePolyline('M0 18L72 18L144 18')).toEqual([{ x: 0, y: 18 }, { x: 72, y: 18 }, { x: 144, y: 18 }])
  })

  it('finds the point at a fraction of the length', () => {
    const at = pointsAlong(parsePolyline('M0 0L100 0L100 100'))
    expect(at(0.25)).toEqual({ x: 50, y: 0 })
    expect(at(0.75)).toEqual({ x: 100, y: 50 })
    expect(at(2)).toEqual({ x: 100, y: 100 })
  })

  it('takes the smallest length / width ratio over the lines, as LibreOffice CalculateHorizontalScalingFactor does', () => {
    expect(fitFactor([{ length: 200, width: 100 }, { length: 200, width: 400 }])).toBe(0.5)
    expect(fitFactor([{ length: 300, width: 100 }])).toBe(3)
    expect(fitFactor([{ length: 300, width: 0 }])).toBe(1)
  })

  it('moves an outline to the right of its direction: down, for one that runs right', () => {
    expect(movedAlongNormals([{ x: 0, y: 5 }, { x: 10, y: 5 }], 3)).toEqual([{ x: 0, y: 8 }, { x: 10, y: 8 }])
  })

  it('follows the edges of what is drawn, between the pixels: a ring has two, running opposite ways', () => {
    const ring = ['#####', '#...#', '#...#', '#####'], edges = tracedEdges((x, y) => (ring[y]![x] === '#' ? 255 : 0), 5, 4)
    const area = (points: { x: number; y: number }[]) => points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]!; return sum + p.x * q.y - q.x * p.y }, 0) / 2
    expect(edges).toHaveLength(2)
    expect(edges.map((edge) => Math.sign(area(edge))).sort()).toEqual([-1, 1])
    const outer = edges.find((edge) => edge.length === Math.max(...edges.map((e) => e.length)))!
    expect(Math.min(...outer.map(({ x }) => x))).toBeCloseTo(0, 1)
    expect(Math.max(...outer.map(({ x }) => x))).toBeCloseTo(5, 1)
  })

  it('keeps only the corners of a straight-sided outline', () => {
    const square = [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1]].map(([x, y]) => ({ x: x!, y: y! }))
    expect(simplified(square, 0.1)).toEqual([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }])
  })
})
