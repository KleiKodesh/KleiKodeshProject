// Biographies ("Toldot Gedolei Yisrael", Biographies.db): every lookup is a service op;
// Core does the searching, ranking and joining. The list is windowed: search returns ids,
// cards are asked for by the rows on screen, details when a card is opened.

import { serviceCall } from './serviceClient'

export interface BiographyEra {
  id: number
  label: string
  count: number
}

/** A source the entries were written from, and how it must be credited. */
export interface BiographyCredit {
  name: string
  author: string | null
  authorSite: string | null
  publisher: string | null
  site: string | null
  license: string | null
  licenseUrl: string | null
  attribution: string | null
  /** The attribution must be shown. */
  required: boolean
}

export interface BiographiesInfo {
  /** False when Biographies.db is not installed. */
  available: boolean
  /** The credit the license requires to be visible. */
  attribution: string
  license: string
  /** The data's NOTICE text (AGPL-3.0 plus the attribution term). */
  notice: string
  release: string | null
  built: string | null
  totalCount: number
  eras: BiographyEra[]
  credits: BiographyCredit[]
}

export interface BiographyLifeEvent {
  hebrew: string | null
  gregorian: string | null
  place: string | null
}

export interface BiographyCard {
  id: number
  name: string
  honorific: string | null
  era: string
  generation: string | null
  knownAs: string[]
  born: BiographyLifeEvent | null
  died: BiographyLifeEvent | null
  summary: string | null
}

/** A teacher, student or relative; `ref` is their own entry's id. */
export interface BiographyPerson {
  name: string
  relation: string | null
  ref: number | null
}

export interface BiographyDetails {
  id: number
  region: string[]
  buried: string | null
  roles: string[]
  mentionedIn: string | null
  teachers: BiographyPerson[]
  students: BiographyPerson[]
  family: BiographyPerson[]
  works: { title: string; description: string | null }[]
  remember: string | null
  sources: { credit: string; title: string | null; url: string }[]
}

/** Most ids one biographiesCards call takes (BiographiesDbQueries.MaxCardsPerCall). */
export const MAX_CARDS_PER_CALL = 200

export function getBiographiesInfo(): Promise<BiographiesInfo> {
  return serviceCall<BiographiesInfo>('biographiesInfo', {})
}

/** Ids of the matching entries, best match first; every entry in era order for an empty query. */
export async function searchBiographies(query: string, eraId: number | null): Promise<number[]> {
  return (await serviceCall<{ ids: number[] }>('biographiesSearch', { query, eraId })).ids
}

export async function getBiographyCards(ids: number[]): Promise<BiographyCard[]> {
  return (await serviceCall<{ cards: BiographyCard[] }>('biographiesCards', { ids })).cards
}

export async function getBiographyDetails(id: number): Promise<BiographyDetails | null> {
  return (await serviceCall<{ details: BiographyDetails | null }>('biographiesDetails', { id })).details
}

// ── Bibliography (the library's books, seforim.db) and the links to the biographies ──

/** Where and when a book was printed, each as the library lists it. */
export interface BookPublication {
  id: number
  places: string[]
  dates: string[]
}

/** Ids of the books whose title or an author contains the query, best first; all books by title when empty. */
export async function searchBibliography(query: string): Promise<number[]> {
  return (await serviceCall<{ bookIds: number[] }>('searchBibliography', { query })).bookIds
}

export async function getBookPublications(bookIds: number[]): Promise<BookPublication[]> {
  return (await serviceCall<{ rows: BookPublication[] }>('getBookPublications', { bookIds })).rows
}

/** The library's books by the person: by author first, then by work title. */
export async function getBiographyBooks(id: number): Promise<number[]> {
  return (await serviceCall<{ bookIds: number[] }>('biographyBooks', { id })).bookIds
}

/** The biography of the book's author, when found for sure. */
export async function getBookBiography(bookId: number): Promise<number | null> {
  return (await serviceCall<{ id: number | null }>('bookBiography', { id: bookId })).id ?? null
}
