/** The paper dropdowns (Pages view, PDF toolbar): a custom paper colour is stored as "#rrggbb". */
export function isPaperColor(value: string | null | undefined): value is string {
  return !!value && /^#[0-9a-f]{6}$/i.test(value)
}

/** Black or white, whichever reads better on this paper colour (WCAG relative luminance). */
export function readableTextOn(hex: string): '#000' | '#fff' {
  const channel = (offset: number) => {
    const c = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  return luminance > 0.179 ? '#000' : '#fff'
}
