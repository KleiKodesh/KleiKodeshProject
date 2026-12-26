// The user's community custom (minhag): which opinion line is primary for each zman group.
// Unset = the custom of the zmanim place's city (e.g. Jerusalem), else none (general).
import { computed, shallowRef, ref, watch } from 'vue'
import { listCommunities, primaryZmanim, ZMAN_GROUPS, type ZmanGroup, type ZmanName } from 'kleikodesh-zmanim'
import { uiLanguage } from '@/i18n'
import { lsDelete, lsGet, lsSet } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'
import { JERUSALEM_ID } from './zmanimPlaces'

const KEY = 'zmanim.community'
/** The default preset. */
export const DEFAULT_COMMUNITY = 'ashkenaz'
/** Stored value meaning "no community": the general lines. */
const NONE = 'none'

const savedRaw = lsGet<unknown>(KEY)
/** The chosen community id, 'none', or '' = follow the place's custom. */
export const chosenCommunity = ref<string>(typeof savedRaw === 'string' ? savedRaw : '')
/** The place the zmanim are for (useZmanim and useNextZman keep it current). */
export const communityPlaceId = ref<number>(JERUSALEM_ID)
const primaryGroups = shallowRef<Partial<Record<ZmanGroup, ZmanName>> | null>(null)
const primaryNames = computed<readonly ZmanName[]>(() => ZMAN_GROUPS.map((g) => primaryGroups.value?.[g]).filter((n): n is ZmanName => !!n))

export function setCommunity(id: string) {
  chosenCommunity.value = id
  if (id) lsSet(KEY, id)
  else lsDelete(KEY)
  announceSharedChange(KEY)
}
// The Word pane and the desktop app share the choice.
onSharedChange(KEY, () => {
  const stored = lsGet<unknown>(KEY)
  chosenCommunity.value = typeof stored === 'string' ? stored : ''
}, (key) => key === KEY)

/**
 * The primary line per group for a chosen community value at a place.
 * Nothing chosen = the default preset, Ashkenaz (candle lighting still follows the place's custom).
 */
export function primaryGroupsFor(chosen: string, placeId: number): Promise<Partial<Record<ZmanGroup, ZmanName>>> {
  return primaryZmanim(chosen === NONE ? null : chosen || DEFAULT_COMMUNITY, placeId)
}

let generation = 0
let started = false

/**
 * Primary lines in group order (empty until loaded). Starts loading on the first call, from a component,
 * so the app has configured the library's asset loader by then.
 */
export function usePrimaryZmanNames() {
  if (!started) { started = true; startWatching() }
  return primaryNames
}

/** The same lines by their group (null until loaded). */
export function usePrimaryZmanGroups() {
  usePrimaryZmanNames()
  return primaryGroups
}

function startWatching() {
  watch([chosenCommunity, communityPlaceId], async ([chosen, placeId]) => {
    const mine = ++generation
    try {
      const groups = await primaryGroupsFor(chosen, placeId)
      if (mine !== generation) return
      primaryGroups.value = groups
    } catch {
      if (mine === generation) primaryGroups.value = {}
    }
  }, { immediate: true })
}

/** Every community, names in the UI language. */
export async function communityOptions(): Promise<Array<{ id: string, name: string }>> {
  return listCommunities(uiLanguage === 'he' ? 'he' : 'en')
}
