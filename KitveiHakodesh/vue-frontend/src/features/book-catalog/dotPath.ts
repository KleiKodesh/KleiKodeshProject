/** A catalog path ("shelf / folder" or "book / section") read with dots instead of slashes. */
export const dotPath = (path: string | null | undefined): string =>
  (path ?? '').replace(/\s*[\\/]\s*/g, ' · ')
