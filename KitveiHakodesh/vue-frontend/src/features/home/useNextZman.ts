import { ref, shallowRef, computed, onMounted, watch, type Ref } from 'vue'
import { t } from '@/i18n'
import { tryOnScopeDispose, useIntervalFn } from '@vueuse/core'
import { ZMAN_NAMES, type ZmanName } from 'kleikodesh-zmanim'
import { zmanLabelKey, type CalendarZmanim } from '@/features/hebrew-calendar/calendarTypes'
import { lsSet } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'
import { useShownZmanNames } from '@/features/hebrew-calendar/zmanimShown'
import { communityPlaceId, usePrimaryZmanGroups } from '@/features/hebrew-calendar/zmanimCommunity'
import type { DayListLine } from '@/features/hebrew-calendar/dayEvents'
import { savedPlaceId, ZMANIM_CITY_KEY } from '@/features/hebrew-calendar/useZmanim'
import type { DayTimedZmanim, Place, RoundSign } from '@/features/hebrew-calendar/zmanimPlaces'

const KEYS = { SETTINGS_ZMANIM_CITY: ZMANIM_CITY_KEY } as const

/** Home bar + popup: the opinion only (e.g. "Magen Avraham"), without its bracketed method. */
function shortZmanLabel(label: string): string {
  return label.replace(/\s*\([^)]*\)\s*$/, '')
}

/**
 * Minutes-remaining thresholds that drive the color cue. Kept tight so the
 * warning only kicks in when the zman is genuinely close — not tens of minutes
 * out.
 */
const SOON_MIN = 20
const IMMINENT_MIN = 8

/**
 * Zmanim with a halachic deadline the user actually races against. Only these
 * get the flashing "imminent" animation; the rest still color when close but
 * don't pulse.
 */
const CRITICAL_KEYS: ReadonlySet<string> = new Set<keyof CalendarZmanim>([
  'alot',
  'alot90',
  'sofShmaGra',
  'sofShmaMga',
  'sofShmaMga16',
  'sofTfillaGra',
  'sofTfillaMga',
  'sofTfillaMga16',
  'sunset',
  'sunsetTerrain',
  'tzeit',
  'tzeit18Sun',
])

export type ZmanUrgency = 'normal' | 'soon' | 'imminent'

export interface NextZman {
  /** A library zman, or a special time of the day (dayEvents.ts). */
  key: string
  label: string
  time: Date
  /** As the calendar prints it. */
  printed: string
  /** Which way the printed minute was rounded. */
  sign: RoundSign
  /** Minutes until the zman (>= 0). */
  minutesUntil: number
  urgency: ZmanUrgency
  /** True only when imminent AND a deadline-critical zman — drives the pulse. */
  flash: boolean
}

export interface ZmanRow {
  key: string
  label: string
  /** A special time of this day (candle lighting, end of Shabbat, a fast...). */
  special: boolean
  time: string // as the calendar prints it, or '—'
  /** Which way the printed minute was rounded. */
  sign: RoundSign
  /** The sun never reaches this zman's angle today. */
  missing: boolean
  isNext: boolean
  passed: boolean
}

/**
 * Tracks the nearest upcoming zman for the home date bar and exposes the full
 * day's table for the "all times" popup.
 *
 * Load-time safety: the zmanim engine (kleikodesh-zmanim) is
 * pulled in via a dynamic import fired in onMounted (mirroring homeDateInfo),
 * so it never lands in the home page's eager bundle and never blocks first
 * paint. Until it resolves, `next` and `rows` are empty and the bar renders
 * without the zman item.
 */
export function useNextZman(shownDay?: Ref<Date | null>) {
  /** Only the lines the user shows in the zmanim tool (default: the common ones). */
  const shownNames = useShownZmanNames()
  const now = ref(new Date())
  /** The place the times are for; null until loaded. */
  const city = shallowRef<Place | null>(null)
  // Candle lighting follows the place's custom.
  const primary = usePrimaryZmanGroups()
  watch(city, (place) => { if (place) communityPlaceId.value = place.id })

  // Lazily-loaded engine + per-day cached Date computations.
  let engine: {
    dayTimedZmanim: (place: Place, date: Date, which: readonly ZmanName[]) => DayTimedZmanim
  } & typeof import('@/features/hebrew-calendar/dayEvents') | null = null
  const ready = ref(false)

  /**
   * Only the shown lines are computed (the bar and the popup show nothing else), the day's
   * special times, and tzeit for the date roll-over: the terrain and elevated lines cost most, and a cold start pays for each one.
   */
  const lines = computed<ZmanName[]>(() => ZMAN_NAMES.filter((n) => n === 'tzeit' || shownNames.value.has(n)))

  interface DayTable { zmanim: DayTimedZmanim, lines: DayListLine[] }
  function buildTable(place: Place, date: Date): DayTable {
    const { dayTimedZmanim, dayEventLines, dayEvents, dayListLines } = engine!
    const il = place.tzid === 'Asia/Jerusalem'
    const special = primary.value ? dayEventLines(date, il, primary.value) : []
    const zmanim = dayTimedZmanim(place, date, [...new Set([...lines.value, ...special])])
    const events = dayEvents(place, date, il, zmanim, primary.value)
    return { zmanim, lines: dayListLines(shownNames.value, zmanim, events, (name) => shortZmanLabel(t(zmanLabelKey(name)))) }
  }
  /** What a day's table depends on, beside the place. */
  const tableKey = (date: Date) => `${date.toDateString()}|${lines.value.join()}|${JSON.stringify(primary.value)}`

  let cachedDayKey = ''
  let cachedToday: DayTable | null = null
  // Tomorrow is computed only when asked: once today's shown zmanim have all passed.
  let cachedTomorrow: DayTable | null = null
  let cachedReference: Date | null = null
  // The one other day picked (calendar / widget day nav): one slot, replaced on each pick.
  let pickedKey = ''
  let pickedDay: DayTable | null = null

  function ensureDay(reference: Date) {
    if (!engine || !city.value) return
    const dayKey = tableKey(reference)
    if (dayKey === cachedDayKey && cachedToday) return
    cachedDayKey = dayKey
    cachedReference = reference
    cachedToday = buildTable(city.value, reference)
    cachedTomorrow = null
  }

  function tomorrowDay(): DayTable | null {
    if (!cachedTomorrow && engine && city.value && cachedReference) {
      const tomorrow = new Date(cachedReference)
      tomorrow.setDate(tomorrow.getDate() + 1)
      cachedTomorrow = buildTable(city.value, tomorrow)
    }
    return cachedTomorrow
  }

  /** The nearest upcoming line, and whether it is tomorrow's. */
  const upcoming = computed<{ line: DayListLine, ms: number, tomorrow: boolean } | null>(() => {
    if (!ready.value) return null
    const current = now.value.getTime()
    ensureDay(now.value)

    // Days are keyed by the actual civil date only — the post-tzeit Hebrew-date
    // advance (HomePageDateBar's dateReference) is display-only and never leaks
    // in here. Search today's zmanim, then roll into tomorrow's once all
    // passed, so the bar always has an upcoming zman to show.
    // The list keeps each variant beside its counterpart, so it is not strictly
    // chronological: take the earliest upcoming zman of the day, not the first listed.
    for (const tomorrow of [false, true]) {
      let best: { line: DayListLine, ms: number, tomorrow: boolean } | null = null
      for (const line of (tomorrow ? tomorrowDay() : cachedToday)?.lines ?? []) {
        // Of the special times only the main ones: not kiddush levana or a fast's further opinions.
        if (line.ms === null || line.ms <= current || (line.special && !line.main)) continue
        if (!best || line.ms < best.ms) best = { line, ms: line.ms, tomorrow }
      }
      if (best) return best
    }
    return null
  })

  const next = computed<NextZman | null>(() => {
    if (!upcoming.value) return null
    const { line, ms } = upcoming.value
    const minutesUntil = Math.max(0, Math.round((ms - now.value.getTime()) / 60000))
    const urgency: ZmanUrgency =
      minutesUntil <= IMMINENT_MIN ? 'imminent' : minutesUntil <= SOON_MIN ? 'soon' : 'normal'
    const flash = urgency === 'imminent' && CRITICAL_KEYS.has(line.key)
    return { key: line.key, label: shortZmanLabel(line.label), time: new Date(ms), printed: line.time ?? '', sign: line.sign, minutesUntil, urgency, flash }
  })

  const displayTime = computed(() => next.value?.printed ?? null)

  /**
   * Today's צאת הכוכבים — exposed so the home date bar can roll the Hebrew date
   * over at nightfall (single source of truth; no second zmanim computation).
   */
  const tzeit = computed<Date | null>(() => {
    if (!ready.value) return null
    ensureDay(now.value)
    return cachedToday?.zmanim.tzeit?.time ?? null
  })

  /** Full day table for the popup — every zman, marking the next + the passed. */
  const rows = computed<ZmanRow[]>(() => {
    if (!ready.value) return []
    // Touch `now` so the table re-marks isNext/passed as time advances, and
    // `upcoming` (which fills the day cache) BEFORE checking the cache — otherwise,
    // with no other reader of it, the first run returns [] forever.
    const current = now.value
    // Another day picked (the separate calendar app): that day's table, nothing marked.
    const picked = shownDay?.value
    if (picked && picked.toDateString() !== current.toDateString()) {
      if (!engine || !city.value) return []
      const key = `${city.value.id}|${tableKey(picked)}`
      if (key !== pickedKey || !pickedDay) { pickedKey = key; pickedDay = buildTable(city.value, picked) }
      return dayRows(pickedDay, null, null)
    }
    pickedKey = ''
    pickedDay = null // back on today: drop the other day's times
    const n = upcoming.value
    if (!cachedToday) return []
    // Show the day the next zman belongs to: today's table normally, tomorrow's
    // once all of today's zmanim have passed (post-tzeit the date display has
    // advanced too, so the popup stays consistent with the bar and the row of
    // the next zman is actually present to highlight).
    const day = (n?.tomorrow ? tomorrowDay() : null) ?? cachedToday
    return dayRows(day, n?.ms ?? null, current)
  })

  /** One day's table; `nextTime`/`current` mark the next and the passed (null: mark none). */
  function dayRows(day: DayTable, nextTime: number | null, current: Date | null): ZmanRow[] {
    return day.lines.map(({ key, label, special, time, sign, ms }) => ({
      key,
      label,
      special,
      time: time ?? '—',
      sign,
      missing: time === null,
      // Match by exact instant, not key, so a rolled-over next zman can never
      // highlight a same-named row from the wrong day.
      isNext: ms !== null && ms === nextTime,
      passed: ms !== null && !!current && ms <= current.getTime(),
    }))
  }

  onMounted(async () => {
    // Deferred load — keeps the zmanim engine out of the home page's critical bundle.
    const [places, events] = await Promise.all([
      import('@/features/hebrew-calendar/zmanimPlaces'), import('@/features/hebrew-calendar/dayEvents'),
    ])
    city.value = await places.loadPlace(savedPlaceId())
    cachedDayKey = '' // force rebuild against the resolved place
    engine = { ...events, dayTimedZmanim: places.dayTimedZmanim }
    now.value = new Date()
    ready.value = true
  })

  useIntervalFn(() => {
    now.value = new Date()
  }, 30_000)

  /** Switch place: saved like the settings page choice, zmanim recomputed now. */
  async function setCity(id: number) {
    lsSet(KEYS.SETTINGS_ZMANIM_CITY, id)
    announceSharedChange(KEYS.SETTINGS_ZMANIM_CITY)
    await showPlace(id)
  }
  async function showPlace(id: number) {
    const { loadPlace } = await import('@/features/hebrew-calendar/zmanimPlaces')
    city.value = await loadPlace(id)
    cachedDayKey = ''
    now.value = new Date()
  }

  // The Word pane and the desktop app share the place: one picked in another page shows here.
  tryOnScopeDispose(onSharedChange(KEYS.SETTINGS_ZMANIM_CITY, async () => {
    const id = savedPlaceId()
    if (id !== undefined && city.value && id !== city.value.id) await showPlace(id)
  }, (key) => key === KEYS.SETTINGS_ZMANIM_CITY))

  return { next, displayTime, tzeit, rows, city, now, setCity }
}
