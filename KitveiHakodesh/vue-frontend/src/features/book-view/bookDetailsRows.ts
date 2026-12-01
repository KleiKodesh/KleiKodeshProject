/**
 * The labelled rows describing a book (authors, category, publication place and date, licence,
 * source...), built from its library metadata. Shared by the book details dialog and the
 * full-text search result header's info popup. Only rows that have a value are returned.
 */
import type { BookMetadataRow } from '@/webview-host/queries.types'
import type { DetailsRow } from '@/components/DetailsDialog.vue'

/** Placeholder values the library uses for "not recorded" - showing them says nothing. */
const UNKNOWN_VALUES = new Set(['unknown'])

function meaningfulValues(values: (string | null | undefined)[]): string[] {
  return values
    .map((value) => value?.trim() ?? '')
    .filter((value) => value !== '' && !UNKNOWN_VALUES.has(value.toLowerCase()))
}

/** Percent-encoded URLs (Wikisource's Hebrew paths) are unreadable; show them decoded. */
function decodeUrlForDisplay(value: string): string {
  try {
    return decodeURI(value)
  } catch {
    return value
  }
}

/** Only web addresses become links; anything else in the column stays plain text. */
function isWebUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

export function buildBookDetailsRows(
  book: BookMetadataRow | null,
  t: (key: string) => string,
  hideDescription: boolean,
): DetailsRow[] {
  if (!book) return []
  // The third element marks a row whose values are URLs: links, decoded, one per line.
  const candidates: [string, (string | null | undefined)[], boolean?][] = [
    [t('bookView.bookInfo.name'), [book.title]],
    // heRef is often identical to the title; repeating it adds nothing.
    [t('bookView.bookInfo.alias'), [book.heRef !== book.title ? book.heRef : null]],
    [t('bookView.bookInfo.collectiveTitle'), [book.collectiveTitle]],
    [t('bookView.bookInfo.author'), book.authors],
    [t('bookView.bookInfo.category'), [book.categoryTitle]],
    [t('bookView.bookInfo.printPlace'), book.publicationPlaces],
    [t('bookView.bookInfo.topics'), book.topics],
    [t('bookView.bookInfo.description'), hideDescription ? [] : [book.description ?? book.shortDescription]],
    [t('bookView.bookInfo.copyright'), book.licenses],
    [t('bookView.bookInfo.editionSource'), book.editionSources, true],
    [t('bookView.bookInfo.digitalSource'), [book.sourceName]],
    [t('bookView.bookInfo.printYear'), book.publicationDates],
  ]
  return candidates
    .map(([label, values, isUrlList]): DetailsRow => {
      const meaningful = meaningfulValues(values)
      if (!isUrlList) return { label, value: meaningful.join(', ') }
      return {
        label,
        value: meaningful.filter((v) => !isWebUrl(v)).join('\n'),
        links: meaningful.filter(isWebUrl).map((href) => ({ text: decodeUrlForDisplay(href), href })),
      }
    })
    .filter((row) => row.value !== '' || (row.links?.length ?? 0) > 0)
}
