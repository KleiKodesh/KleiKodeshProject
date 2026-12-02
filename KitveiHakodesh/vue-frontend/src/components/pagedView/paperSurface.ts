// The paper choice (PaperDropdown: the theme's colours, white, or a custom colour) on a view that is not pages - the book's
// lines view, FastDocView's flowing view: its background and text take the paper, as the Pages view's pages do.
import { isPaperColor, readableTextOn } from '@/utils/paperColor'
import './paperSurface.css'

/** Class and style for the element showing the text. The theme's paper: nothing (the view keeps its own look). */
export function paperSurface(
  paper: string | undefined,
  /** The view's own colour variables for that paper (FastDocView's --fdv-*), from its colour and its text colour. */
  extras?: (background: string, text: string) => Record<string, string>,
): { class: Record<string, boolean>; style: Record<string, string> | undefined } {
  const surface = (background: string, text: string) => ({
    class: { 'paper-surface': true },
    style: { '--paper-background': background, '--paper-color': text, colorScheme: text === '#000' ? 'light' : 'dark', ...extras?.(background, text) },
  })
  if (paper === 'white') return surface('#fff', '#000')
  if (paper && isPaperColor(paper)) return surface(paper, readableTextOn(paper))
  return { class: {}, style: undefined }
}
