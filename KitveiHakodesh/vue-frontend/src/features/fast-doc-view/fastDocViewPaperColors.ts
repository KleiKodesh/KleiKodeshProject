/** The document's own colours on a chosen paper (its --fdv-* variables), from the paper and its text colour: the Pages view's
 *  pages and the flowing view alike. */
export function fastDocViewPaperColors(background: string, text: string): Record<string, string> {
  return {
    '--fdv-text': text,
    '--fdv-muted': `color-mix(in srgb, ${text} 65%, ${background})`,
    '--fdv-muted-strong': `color-mix(in srgb, ${text} 80%, ${background})`,
    '--fdv-rule': `color-mix(in srgb, ${text} 25%, ${background})`,
    '--fdv-frame-border': `color-mix(in srgb, ${text} 25%, ${background})`,
    '--fdv-table-border': `color-mix(in srgb, ${text} 45%, ${background})`,
  }
}
