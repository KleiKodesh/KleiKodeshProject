import { dotPath } from './dotPath'
import { normalize } from '@/utils/normalizeText'

/**
 * A book's second line is TAGS, not its full path: words that say what the book is, beside
 * its title. The catalog folders the book sits in give most of the tags, and its author is
 * the last one. A tag the title already says (a shelf named after the commentator, the
 * book's own name in its folder, the author in "רש"י על …") is left out, and so is a repeat.
 * Compared without quote marks: folders write ״ where titles often write ".
 */
export function bookTagsLine(title: string, authors: string | null | undefined, parentPath: string | null | undefined): string {
  const author = authors?.trim() ?? ''
  // Whole words only: a short tag inside a longer title word is not something the title says.
  const normTitle = ` ${normalize(title).replace(/\s+/g, ' ')} `
  const normAuthor = normalize(author)
  // The author stays last even when a folder carries their name too.
  const folders = dotPath(parentPath).split(' · ').map((t) => t.trim()).filter((t) => normalize(t) !== normAuthor)
  const tags: string[] = []
  const seen = new Set<string>()
  for (const tag of [...folders, author]) {
    const norm = normalize(tag)
    if (!norm || normTitle.includes(` ${norm.replace(/\s+/g, ' ')} `) || seen.has(norm)) continue
    seen.add(norm)
    tags.push(tag)
  }
  return tags.join(' · ')
}
