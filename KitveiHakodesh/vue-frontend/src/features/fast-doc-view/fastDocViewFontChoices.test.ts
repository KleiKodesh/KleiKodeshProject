import { expect, it } from 'vitest'
import { grownFontSize } from './fastDocViewFontChoices'

it('Grow / Shrink Font: 2 pt a step from the size shown, as the service, from 2 to 1000 pt', () => {
  expect([[11, 1], [11, -1], [72, 1], [12.5, 2], [2, -1], [999, 1]].map(([points, steps]) => grownFontSize(points!, steps!))).toEqual([13, 9, 74, 16.5, 2, 1000])
})
