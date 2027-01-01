import { ref } from 'vue'
import { serviceCall } from './serviceClient'
import { logged } from '@/utils/errorLog'
import { expectServiceRestart, getDbPathInfo, waitForServiceRestart } from './bridge'
import { isSameLibrary, libraryIsSwitching } from './knownLibrary'
import { onDbPathChanged } from './seforimDb'

interface OwnLibraryInfo {
  path: string
  exists: boolean
  sizeBytes: number
  inUse: boolean
  declined: boolean
  /** Another library is on this computer, and is read once ours is deleted. */
  hasOther: boolean
}

/** The open question to the reader, or null. App.vue shows it; `answer` settles the promise. */
export const ownLibraryOffer = ref<{ sizeBytes: number; answer: (freeIt: boolean) => void } | null>(null)

/** Show the question. "Keep" is remembered, so the next launch does not ask again. */
function ask(sizeBytes: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    ownLibraryOffer.value = {
      sizeBytes,
      answer: (freeIt) => {
        ownLibraryOffer.value = null
        if (!freeIt) void serviceCall('declineOwnSeforimLibraryDeletion', {}).catch(logged('ownLibraryOffer: serviceCall'))
        resolve(freeIt)
      },
    }
  })
}

/**
 * The reader is leaving a library for another one. When the one being left is the copy this
 * app downloaded itself, ask whether to delete it to free the disk space.
 *
 * True = delete it (the caller does that once the service has let go of the file).
 * Anything unexpected answers false: a library is never deleted on a guess.
 */
export async function askToFreeOwnLibrary(previousPath: string, newPath: string): Promise<boolean> {
  try {
    const own = await serviceCall<OwnLibraryInfo>('ownSeforimLibraryInfo', {})
    if (!own?.exists) return false
    if (!isSameLibrary(previousPath, own.path)) return false
    if (isSameLibrary(newPath, own.path)) return false
    return await ask(own.sizeBytes)
  } catch {
    return false
  }
}

/**
 * At launch: the app moved to another library without being told to — Otzaria or Zayit was
 * installed after our copy was downloaded, and it is found first. Same question, once. The
 * service is already on the other library, so the delete can go ahead at once.
 */
export async function offerToFreeOwnLibraryAtStart(): Promise<void> {
  try {
    const own = await serviceCall<OwnLibraryInfo>('ownSeforimLibraryInfo', {}, undefined, { background: true })
    if (!own?.exists || own.inUse || own.declined) return
    if (await ask(own.sizeBytes)) await freeOwnLibrary()
  } catch {
    /* no question, no delete */
  }
}

/** Delete our downloaded copy. Call only after the service restarted onto the other library. */
export async function freeOwnLibrary(): Promise<void> {
  try {
    await serviceCall('deleteOwnSeforimLibrary', {})
  } catch {
    /* the space stays used; nothing the reader needs depends on it */
  }
}

/** Our copy: the room it takes on the disk (with what a download or update left beside it), and whether another one is there. */
export function ownLibraryInfo(): Promise<OwnLibraryInfo> {
  return serviceCall<OwnLibraryInfo>('ownSeforimLibraryInfo', {})
}

/**
 * The user deletes our copy from the settings page: a download or update of it stops, and the files go. While it is the
 * library in use the service restarts to let go of it, and the page then starts clean on the library that is left, or on
 * none. 'inUse' (another program holds the file) and 'notes' (they could not be copied) = not deleted, everything is as before.
 */
export async function deleteOwnLibrary(): Promise<'deleted' | 'inUse' | 'notes'> {
  const before = (await getDbPathInfo())?.path ?? ''
  await expectServiceRestart()
  const reply = await serviceCall<{ restarting?: boolean; error?: string }>('removeOwnSeforimLibrary', {})
  if (reply.error) return reply.error === 'notes' ? 'notes' : 'inUse'
  if (!reply.restarting) return 'deleted'
  libraryIsSwitching()
  await waitForServiceRestart()
  const info = await getDbPathInfo()
  // No answer: nothing is wiped on a guess. The page that loads finds out (knownLibrary.ts).
  if (!info) { window.location.reload(); return 'deleted' }
  const now = info.path
  if (isSameLibrary(before, now)) { libraryIsSwitching(false); return 'inUse' }
  await onDbPathChanged(before, now)
  return 'deleted'
}
