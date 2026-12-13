<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIntervalFn } from '@vueuse/core'
import { IconFolderAdd20Regular, IconDelete20Regular } from '@iconify-prerendered/vue-fluent'
import SettingRow from './SettingRow.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { serviceSetupErrorText } from '@/components/serviceUnavailableTexts'
import {
  getServiceInstallOffer,
  openServiceSetup,
  getExcludedFolders,
  setExcludedFolders,
  pickFolder,
} from '@/webview-host/bridge'

const { t } = useI18n()

// Service install: offered only when the host runs without the Windows service (file search is off).
// The button opens the installed setup's Modify / Repair screen, which installs the service (the
// app itself never asks for admin rights). Once the service runs it takes over from the console copy;
// after setup opens the offer is rechecked every few seconds (stops once it clears, or on unmount).
const serviceInstallOffer = ref(false)
const installing = ref(false)
const setupError = ref('')

const offerRecheck = useIntervalFn(async () => {
  serviceInstallOffer.value = await getServiceInstallOffer()
  if (!serviceInstallOffer.value) offerRecheck.pause()
}, 3000, { immediate: false })

async function runOpenSetup() {
  installing.value = true
  setupError.value = ''
  try {
    const result = await openServiceSetup()
    if (result.ok || result.error === 'SetupAlreadyOpen') offerRecheck.resume()
    if (!result.ok) {
      console.error('[settings] open setup failed:', result.error, result.detail)
      setupError.value = serviceSetupErrorText(result.error)
    }
  } finally {
    installing.value = false
  }
}

// ── Excluded folders ──────────────────────────────────────────────────────────
// Listed right in the page; every add / remove is saved at once (the service persists the list
// beside its file-search index and applies it at search time, no reindex).

const folders = ref<string[]>([])
const isLoading = ref(true)
const errorMessage = ref('')

onMounted(async () => {
  try {
    const [offer, list] = await Promise.all([getServiceInstallOffer(), getExcludedFolders()])
    serviceInstallOffer.value = offer
    folders.value = list
  } catch (error) {
    console.error('[settings] excluded folders load failed:', error)
    errorMessage.value = error instanceof Error ? error.message : t('settings.excluded.saveFailed')
  } finally {
    isLoading.value = false
  }
})

// Saves run one after the other, so a failed one reverts only its own change and the
// service receives the lists in the order the user made them.
let saveChain: Promise<void> = Promise.resolve()

function save(change: (current: string[]) => string[]): Promise<void> {
  const run = async () => {
    errorMessage.value = ''
    const previous = folders.value
    const next = change(previous)
    folders.value = next
    try {
      await setExcludedFolders(next)
    } catch (error) {
      console.error('[settings] setExcludedFolders failed:', error)
      folders.value = previous
      errorMessage.value = error instanceof Error ? error.message : t('settings.excluded.saveFailed')
    }
  }
  saveChain = saveChain.then(run)
  return saveChain
}

async function addFolder() {
  const picked = await pickFolder(t('settings.excluded.pickTitle'))
  if (!picked) return
  // Already listed: nothing to add.
  if (folders.value.some((f) => f.toLowerCase() === picked.toLowerCase())) return
  await save((current) => [...current, picked])
}

async function removeFolder(folder: string) {
  await save((current) => current.filter((f) => f !== folder))
}
</script>

<template>
  <div data-section="section-localfiles" :data-section-label="$t('settings.advanced.localFilesSection')">
    <div id="section-localfiles" class="section-label">{{ $t('settings.advanced.localFilesSection') }}</div>

    <SettingRow
      v-if="serviceInstallOffer"
      :label="$t('settings.advanced.service')"
      :hint="setupError || $t('settings.advanced.serviceHint')"
    >
      <button class="settings-btn" :disabled="installing" @click="runOpenSetup">
        {{ installing ? $t('settings.advanced.installing') : $t('settings.advanced.install') }}
      </button>
    </SettingRow>

    <SettingRow
      :label="$t('settings.advanced.excluded')"
      :hint="$t('settings.advanced.excludedHint')"
    >
      <div class="excluded">
        <p v-if="!isLoading && folders.length === 0" class="excluded-empty">{{ $t('settings.excluded.empty') }}</p>
        <div v-for="folder in folders" :key="folder" class="excluded-item">
          <span class="excluded-path">{{ folder }}</span>
          <button class="excluded-remove" :title="$t('settings.excluded.remove')" @click="removeFolder(folder)">
            <IconDelete20Regular />
          </button>
        </div>

        <button class="excluded-item excluded-add" @click="addFolder">
          <IconFolderAdd20Regular />
          <span>{{ $t('settings.excluded.add') }}</span>
        </button>

        <MessageBanner v-if="errorMessage" :message="errorMessage" @dismiss="errorMessage = ''" />
      </div>
    </SettingRow>
  </div>
</template>

<style scoped>
/* Folder list inside the card: rows parted by a thin band of page colour, no lines. */
.excluded {
  width: 100%;
  box-sizing: border-box;
}
.excluded-empty {
  margin: 0;
  padding: 8px 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.excluded-item {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 48px;
  padding: 8px 0;
  box-sizing: border-box;
  font-size: 14px;
  color: var(--text-primary);
  border-block-end: 2px solid var(--bg-primary);
}
.excluded-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: ltr;
  text-align: end;
}
.excluded-remove {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
}
.excluded-remove:hover {
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
}
/* theme.css pins `svg { color: var(--text-secondary) }`; re-point the icons. */
.excluded-remove svg {
  width: 20px;
  height: 20px;
  color: var(--text-secondary);
}
.excluded-remove:hover svg {
  color: var(--status-danger);
}
.excluded-add {
  width: 100%;
  border: none;
  border-block-end: none;
  background: transparent;
  cursor: pointer;
  text-align: start;
  font: inherit;
  font-size: 14px;
  color: var(--accent-color);
}
.excluded-add:hover span {
  text-decoration: underline;
}
.excluded-add svg {
  width: 20px;
  height: 20px;
  color: inherit;
}
</style>
