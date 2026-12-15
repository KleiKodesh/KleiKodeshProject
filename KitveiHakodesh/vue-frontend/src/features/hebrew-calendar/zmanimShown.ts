// Which zman lines the zmanim tool shows. By default a short list of the common opinions
// (plus the user's community lines); the user can tick other opinions in the tool's settings
// panel. The choice is saved; "reset" goes back to the default.
import { computed, ref } from 'vue'
import { ZMAN_NAMES, type ZmanName } from 'kleikodesh-zmanim'
import { lsDelete, lsGet, lsSet } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'
import { usePrimaryZmanNames } from './zmanimCommunity'

const KEY = 'zmanim.shown'

/** The common default lines. Names the library doesn't have (yet) are simply skipped. */
export const DEFAULT_SHOWN: readonly string[] = [
  'chatzotNight', 'alot90', 'misheyakir', 'sunriseTerrain',
  'sofShmaMga90', 'sofShmaGra', 'sofTfillaMga90', 'sofTfillaGra', 'chatzot', 'minchaGedola30',
  'minchaKetana', 'plagAlot90Tzeit645', 'sunsetElevated', 'tzeit18Sun',
]

/** Candle-lighting lines belong to Fridays and the eve of Yom Tov only. */
export function isCandleLine(name: string): boolean {
  return name.startsWith('candles')
}

/** Opinion groups for the settings panel, in the library's (chronological) order. */
const GROUP_OF: Array<[RegExp, string]> = [
  [/^chatzotNight/, 'chatzotNight'], [/^alot/, 'alot'], [/^misheyakir/, 'misheyakir'], [/^sunrise/, 'sunrise'],
  [/^sofShma/, 'sofShma'], [/^sofTfilla/, 'sofTfilla'], [/^chatzot/, 'chatzot'], [/^minchaGedola/, 'minchaGedola'],
  [/^minchaKetana/, 'minchaKetana'], [/^plag/, 'plag'], [/^candles/, 'candles'], [/^sunset/, 'sunset'],
  [/^beinHashmashot|^bh/, 'beinHashmashot'], [/^tzeitRt/, 'tzeitRt'], [/^tzeit/, 'tzeit'],
]
export function zmanGroup(name: string): string {
  return GROUP_OF.find(([re]) => re.test(name))?.[1] ?? 'other'
}

/** [group, names[]] in library order. */
export const ZMAN_GROUP_LIST: Array<[string, ZmanName[]]> = (() => {
  const map = new Map<string, ZmanName[]>()
  for (const n of ZMAN_NAMES) {
    const g = zmanGroup(n)
    if (!map.has(g)) map.set(g, [])
    map.get(g)!.push(n)
  }
  return [...map]
})()

function stored(): string[] | null {
  const saved = lsGet<unknown>(KEY)
  return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string') : null
}
/** The user's own selection; null = the default. */
const custom = ref<string[] | null>(stored())
/** The Word pane and the desktop app share the selection: another page's change is read again. */
function readStored() {
  const now = stored()
  if (JSON.stringify(now) !== JSON.stringify(custom.value)) custom.value = now
}
onSharedChange(KEY, readStored, (key) => key === KEY)

/**
 * A preset's lines: the default (Ashkenaz) list, where each of the community's lines takes the place of
 * that zman's default lines - unless the default already shows it (then that zman stays as it is).
 */
export function presetLines(primary: readonly string[]): Set<string> {
  const lines = new Set(DEFAULT_SHOWN)
  for (const name of primary) {
    if (lines.has(name)) continue
    const group = zmanGroup(name)
    for (const l of [...lines]) if (zmanGroup(l) === group) lines.delete(l)
    lines.add(name)
  }
  return lines
}

/** The names to show: the user's own edits, else the chosen preset (community custom) - Ashkenaz by default. */
export function useShownZmanNames() {
  const primary = usePrimaryZmanNames()
  return computed<Set<string>>(() => (custom.value ? new Set(custom.value) : presetLines(primary.value)))
}

export const isCustomSelection = computed(() => custom.value !== null)

export function setZmanShown(shown: ReadonlySet<string>, name: string, on: boolean) {
  readStored()
  const next = new Set(custom.value ?? shown)   // the stored selection, not a copy another page changed since
  if (on) next.add(name)
  else next.delete(name)
  custom.value = ZMAN_NAMES.filter((n) => next.has(n))
  lsSet(KEY, custom.value)
  announceSharedChange(KEY)
}

export function resetZmanShown() {
  custom.value = null
  lsDelete(KEY)
  announceSharedChange(KEY)
}
