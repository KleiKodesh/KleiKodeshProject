import type { ThemeColors } from './themeTypes'

export function hexToRgb(hex: string): string {
  const r = hexToRgbObj(hex)
  return `${r.r}, ${r.g}, ${r.b}`
}

export function hexToRgbObj(hex: string): { r: number; g: number; b: number } {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  if (!m || !m[1] || !m[2] || !m[3]) return { r: 255, g: 255, b: 255 }
  return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) }
}

export function lighten(color: string, amount: number): string {
  const hex = color.replace('#', '')
  const channels = [0, 2, 4].map((i) =>
    Math.min(255, Math.max(0, parseInt(hex.slice(i, i + 2), 16) + amount)),
  )
  return '#' + channels.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')
}

export function darken(color: string, amount: number): string {
  return lighten(color, -amount)
}

/** Channel-wise linear mix of two hex colors; t=0 → a, t=1 → b. */
export function mixHex(a: string, b: string, t: number): string {
  const ca = hexToRgbObj(a)
  const cb = hexToRgbObj(b)
  const ch = (x: number, y: number) => Math.round(x + (y - x) * t)
  return (
    '#' +
    [ch(ca.r, cb.r), ch(ca.g, cb.g), ch(ca.b, cb.b)]
      .map((x) => x.toString(16).padStart(2, '0'))
      .join('')
  )
}

/** WCAG relative luminance of a hex color, 0 (black) to 1 (white). */
function luminance(hex: string): number {
  const { r, g, b } = hexToRgbObj(hex)
  const lin = (x: number) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio of two hex colors, 1 (the same) to 21 (black on white). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

export function isDarkColor(hex: string): boolean {
  const { r, g, b } = hexToRgbObj(hex)
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5
}

export function adjustAlpha(isDark: boolean) {
  return {
    hover: `rgba(${isDark ? '255, 255, 255' : '0, 0, 0'}, ${isDark ? 0.08 : 0.06})`,
    active: `rgba(${isDark ? '255, 255, 255' : '0, 0, 0'}, ${isDark ? 0.12 : 0.09})`,
  }
}

export function generateThemeColors(
  backgroundColor: string,
  textColor: string,
  accentColor: string,
): ThemeColors {
  const isDark = isDarkColor(backgroundColor)
  const { hover, active } = adjustAlpha(isDark)
  return {
    bgPrimary: isDark ? lighten(backgroundColor, 5) : darken(backgroundColor, 4),
    bgSecondary: isDark ? lighten(backgroundColor, 15) : darken(backgroundColor, 12),
    bgTertiary: isDark ? lighten(backgroundColor, 8) : darken(backgroundColor, 8),
    textPrimary: textColor,
    textSecondary: isDark ? darken(textColor, 40) : lighten(textColor, 60),
    borderColor: isDark ? lighten(backgroundColor, 25) : darken(backgroundColor, 20),
    accentColor,
    hoverBg: hover,
    activeBg: active,
  }
}
