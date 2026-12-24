// The app's door to the kleikodesh-zmanim library (submodule ../kleikodesh-zmanim.js):
// places by numeric id, names in the UI language, and the day's zmanim.
// The data files ship beside the app in zmanim/ (see zmanimAssets in vite.config.ts) and
// are read on first need: names only when a picker opens, the coordinates when zmanim
// are first computed.
import {
  configure, epochMs, formatTime, getPlace, getTerrainHorizon, listPlaces, nearestPlaceId, placeTree as libraryPlaceTree, ROUNDING, searchPlaces,
  toCivilDate, ZMAN_NAMES, zmanInstants, type Lang, type Place, type PlaceOption, type PlaceTree, type ZmanName,
} from 'kleikodesh-zmanim'
import { uiLanguage } from '@/i18n'
import { ELEVATED_ZMANIM, type CalendarZmanim } from './calendarTypes'
import { roundSign, type RoundSign } from './zmanRounding'
import { logged } from '@/utils/errorLog'

export { roundSign, type RoundSign }

export { ELEVATED_ZMANIM }

export type { Place, PlaceOption, PlaceTree }

configure({ baseUrl: new URL(`${import.meta.env.BASE_URL}zmanim/`, document.baseURI) })

/** The default place. */
export const JERUSALEM_ID = 1

const lang: Lang = uiLanguage === 'he' ? 'he' : 'en'

/** Every place name in the UI language; index = place id (index 0 is empty). */
export function placeNames(): Promise<readonly string[]> {
  return listPlaces(lang)
}

/** One place's name in the UI language. */
export async function placeName(id: number): Promise<string> {
  return (await placeNames())[id] ?? ''
}

/** Places whose name contains [query], in the UI language. */
export function findPlaces(query: string): Promise<Array<{ id: number, name: string }>> {
  return searchPlaces(query, lang, Number.MAX_SAFE_INTEGER)
}

/** A place with its terrain horizon attached (for the terrain sunrise/sunset lines; null where it has none). */
async function withTerrain(place: Place): Promise<Place> {
  const terrainHorizon = await getTerrainHorizon(place.id).catch(logged('zmanimPlaces: getTerrainHorizon', null))
  return { ...place, terrainHorizon }
}

/** The saved place, or Jerusalem when nothing valid is saved (older versions saved a name). */
export async function loadPlace(saved: unknown): Promise<Place> {
  if (typeof saved === 'number' && Number.isInteger(saved) && saved > 0) {
    try {
      return await withTerrain(await getPlace(saved))
    } catch {
      // An id this place list does not have: fall back below.
    }
  }
  return withTerrain(await getPlace(JERUSALEM_ID))
}

/** The listed place nearest to a point. */
export async function nearestPlace(lat: number, lng: number): Promise<Place> {
  return withTerrain(await getPlace(await nearestPlaceId(lat, lng)))
}

/** The three-step place picker (country > city > neighbourhood) in the UI language; the library sorts each list on first ask. */
export function placeTree(): Promise<PlaceTree> {
  return libraryPlaceTree(lang)
}

/** One zman: its instant, its printed HH:MM and which way that minute was rounded. */
export interface TimedZman {
  time: Date
  printed: string
  sign: RoundSign
}

export type DayTimedZmanim = Record<ZmanName, TimedZman | null>

/**
 * The day's zmanim with their instants (null where the sun never gets there, or on error).
 * [which]: only these lines are computed (the rest are null); the terrain and elevated lines cost most.
 */
export function dayTimedZmanim(place: Place, date: Date, which: readonly ZmanName[] = ZMAN_NAMES): DayTimedZmanim {
  const day = {} as DayTimedZmanim
  let instants: Partial<Record<ZmanName, bigint | null>> = {}
  try {
    instants = zmanInstants(place, toCivilDate(date), which)
  } catch {
    // Leave every row empty.
  }
  for (const name of ZMAN_NAMES) {
    const ns = instants[name]
    if (ns == null || (place.elevation <= 0 && ELEVATED_ZMANIM.has(name))) { day[name] = null; continue }
    const ms = epochMs(ns)
    day[name] = { time: new Date(ms), printed: formatTime(ms, ROUNDING[name], place.tzid), sign: roundSign(ms, ROUNDING[name]) }
  }
  return day
}

/** The rounding direction of each timed zman's printed minute. */
export function zmanimSigns(day: DayTimedZmanim): Record<ZmanName, RoundSign> {
  return Object.fromEntries(ZMAN_NAMES.map((name) => [name, day[name]?.sign ?? null])) as Record<ZmanName, RoundSign>
}

/** The printed HH:MM of each timed zman. */
export function printedZmanim(day: DayTimedZmanim): CalendarZmanim {
  return Object.fromEntries(ZMAN_NAMES.map((name) => [name, day[name]?.printed ?? null])) as CalendarZmanim
}
