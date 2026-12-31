/**
 * A document's colour as the service writes it (FastDocView: Html/WordHtmlColor.cs Css, the same formulas): the colour itself and its dark theme's variant,
 * which keeps hue and chroma and inverts the lightness in CIELAB (Chromium: dark_mode_color_filter.cc LABColorFilter::InvertColor).
 */
const WHITE = [0.95047, 1, 1.08883] as const

const toLinear = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
const labF = (value: number) => value > 216 / 24389 ? Math.cbrt(value) : (24389 / 27 * value + 16) / 116
const labInverse = (value: number) => value ** 3 > 216 / 24389 ? value ** 3 : (116 * value - 16) / (24389 / 27)
const toByte = (linear: number) => {
  const value = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055
  return Math.min(Math.max(Math.round(value * 255), 0), 255)
}

/** `light` as "#RRGGBB", in the case the document has it in. */
export function themeColor(light: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => toLinear(Number.parseInt(light.slice(at, at + 2), 16) / 255)) as [number, number, number]
  const fx = labF((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / WHITE[0]), fy = labF((0.2126729 * r + 0.7151522 * g + 0.0721750 * b) / WHITE[1]), fz = labF((0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / WHITE[2])
  const lightness = Math.min(110 - (116 * fy - 16), 100), y = (lightness + 16) / 116
  const X = labInverse(y + (fx - fy)) * WHITE[0], Y = labInverse(y) * WHITE[1], Z = labInverse(y - (fy - fz)) * WHITE[2]
  const dark = [3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z, -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z, 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z]
  return `light-dark(${light},#${dark.map((one) => toByte(one).toString(16).padStart(2, '0')).join('')})`
}

/** Word's highlight colours (WordHtmlText.HighlightCss, WordHtmlColor.TryParse). */
export const HIGHLIGHTS: Readonly<Record<string, string>> = {
  black: '#000000', blue: '#0000ff', cyan: '#00ffff', green: '#008000', magenta: '#ff00ff', red: '#ff0000', yellow: '#ffff00', white: '#ffffff',
  darkYellow: '#808000', darkGreen: '#008000', darkBlue: '#000080', darkRed: '#800000', darkCyan: '#008080', darkMagenta: '#800080', darkGray: '#808080', lightGray: '#c0c0c0',
}
