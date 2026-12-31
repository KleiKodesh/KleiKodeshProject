import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { folderIndexGetLocation, folderIndexSetLocation, pickFolder, type FolderIndexLocation, type FolderIndexLocationKind } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import { useFolderIndexes } from './useFolderIndexes'

/** Where a place's indexes are kept, and a change at any time (the existing indexes move there at once, their build goes on):
 *  shared by the index tabs' line and the settings' row. */
export function useFolderIndexLocation(location: FolderIndexLocationKind) {
  const { t } = useI18n()
  const { refresh } = useFolderIndexes()
  const current = ref<FolderIndexLocation | null>(null)
  const moving = ref(false)
  const notice = ref<{ message: string; details: string } | null>(null)

  onMounted(async () => {
    try { current.value = await folderIndexGetLocation(location) } catch (e) { logError(`folder index location: read ${location}`, e) }
  })

  /** `pick`: a folder the user picks; else back beside the app. True when the new place was saved. */
  async function move(pick: boolean): Promise<boolean> {
    if (moving.value) return false
    let folder = ''
    if (pick) {
      folder = (await pickFolder(t('userSpace.folderIndex.location.pickTitle'))) ?? ''
      if (!folder) return false
    }
    moving.value = true
    notice.value = null
    try {
      current.value = await folderIndexSetLocation(location, folder)
      if (current.value.moveError) notice.value = { message: t('userSpace.folderIndex.location.moveFailed'), details: current.value.moveError }
      void refresh()
      return true
    } catch (e) {
      logError(`folder index location: move ${location} to ${folder}`, e)
      notice.value = { message: t('userSpace.folderIndex.location.changeFailed'), details: e instanceof Error ? e.message : String(e) }
      return false
    } finally {
      moving.value = false
    }
  }

  return { current, moving, notice, move }
}
