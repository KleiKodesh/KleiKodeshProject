<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconFolderAdd20Regular, IconDelete20Regular } from '@iconify-prerendered/vue-fluent'
import SettingRow from './SettingRow.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import {
  getServiceInstallOffer,
  installService,
  getExcludedFolders,
  setExcludedFolders,
  pickFolder,
} from '@/webview-host/bridge'

const { t } = useI18n()

// Service install: offered only when the host runs without the Windows service (file search is off).
// The install raises the admin prompt once; on success the page reloads onto the service.
const serviceInstallOffer = ref(false)
const installing = ref(false)

async function runInstallService() {
  installing.value = true
  try {
    if (await installService()) location.reload()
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
      :hint="$t('settings.advanced.serviceHint')"
    >
      <button class="settings-btn" :disabled="installing" @click="runInstallService">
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
.excluded {
  width: 100%;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
}

.excluded-empty {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.excluded-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  font-size: 12px;
  color: var(--text-primary);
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
  padding: 4px;
  border: none;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
}

.excluded-remove:hover {
  background: color-mix(in srgb, var(--status-danger) 16%, transparent);
}

/* theme.css pins `svg { color: var(--text-secondary) }`; re-point the icons. */
.excluded-remove svg {
  width: 16px;
  height: 16px;
  color: var(--status-danger);
}

.excluded-add {
  width: 100%;
  border: none;
  background: transparent;
  cursor: pointer;
  padding: 0;
  text-align: start;
  color: var(--accent-color);
}

.excluded-add:hover span {
  text-decoration: underline;
}

.excluded-add svg {
  width: 16px;
  height: 16px;
  color: inherit;
}
</style>
