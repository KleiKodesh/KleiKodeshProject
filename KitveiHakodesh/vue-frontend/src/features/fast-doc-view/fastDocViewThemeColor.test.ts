import { expect, it } from 'vitest'
import { HIGHLIGHTS, themeColor } from './fastDocViewThemeColor'

// what the service wrote for them (WordHtmlColor.Css, WordHtmlText.HighlightCss)
it.each([
  'light-dark(#000000,#ffffff)',
  'light-dark(#002060,#ebe9ff)',
  'light-dark(#0070C0,#589df2)',
  'light-dark(#00B050,#008428)',
  'light-dark(#00B0F0,#006faa)',
  'light-dark(#010101,#ffffff)',
  'light-dark(#1F4E79,#9ec3f6)',
  'light-dark(#7030A0,#e69dff)',
  'light-dark(#7F7F7F,#888888)',
  'light-dark(#92D050,#135b00)',
  'light-dark(#C00000,#ff704c)',
  'light-dark(#FDE9D9,#33261a)',
  'light-dark(#FF0000,#ff200d)',
  'light-dark(#FFC000,#643c00)',
  'light-dark(#FFFF00,#2f2500)',
  'light-dark(#FFFFFF,#1b1b1b)',
])('%s', (css) => { expect(themeColor(css.slice('light-dark('.length, 'light-dark(#000000'.length))).toBe(css) })

it.each([
  ['black', 'light-dark(#000000,#ffffff)'],
  ['blue', 'light-dark(#0000ff,#d18eff)'],
  ['cyan', 'light-dark(#00ffff,#003c42)'],
  ['darkBlue', 'light-dark(#000080,#ffdbff)'],
  ['darkCyan', 'light-dark(#008080,#3ea4a3)'],
  ['darkGray', 'light-dark(#808080,#878787)'],
  ['darkGreen', 'light-dark(#008000,#4aaf39)'],
  ['darkMagenta', 'light-dark(#800080,#ff9cff)'],
  ['darkRed', 'light-dark(#800000,#ffac8e)'],
  ['darkYellow', 'light-dark(#808000,#91901b)'],
  ['green', 'light-dark(#008000,#4aaf39)'],
  ['lightGray', 'light-dark(#c0c0c0,#4c4c4c)'],
  ['magenta', 'light-dark(#ff00ff,#de00e0)'],
  ['red', 'light-dark(#ff0000,#ff200d)'],
  ['white', 'light-dark(#ffffff,#1b1b1b)'],
  ['yellow', 'light-dark(#ffff00,#2f2500)'],
])('highlight %s', (name, css) => { expect(themeColor(HIGHLIGHTS[name]!)).toBe(css) })
