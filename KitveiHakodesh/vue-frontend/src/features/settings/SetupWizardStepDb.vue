<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { onDbPathChanged } from '@/webview-host/seforimDb'
import MessageBanner from '@/components/MessageBanner.vue'
import { useSeforimLibraryDownload } from '@/composables/useSeforimLibraryDownload'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
import {
  getDbPathInfo,
  listSeforimLibraries,
  pickDbPath as pickDbPathWithDialog,
  pickFolder,
  pickLibraryArchivePath,
  setDbPath,
  type FoundSeforimLibrary,
} from '@/webview-host/bridge'
import {
  IconFolderOpen20Regular,
  IconArrowDownload20Regular,
  IconArchive20Regular,
  IconLibrary20Regular,
  IconCheckmark20Regular,
} from '@iconify-prerendered/vue-fluent'

// The KitveiHakodesh service owns the path: it shows the native dialog (or validates a
// typed path), persists it to the registry and restarts on the new DB (rebuilding a
// stale search index). Either way the page reloads afterwards.
const dbPath = ref('')
const devInput = ref('')
const devError = ref('')

/** The libraries found on this computer, the one in use marked. */
const libraries = ref<FoundSeforimLibrary[]>([])
const isSwitching = ref(false)
/** The library in use is one of the listed ones, so the file card need not name it. */
const isListedInUse = computed(() => libraries.value.some((l) => l.current))

onMounted(() => {
  listSeforimLibraries().then((found) => { libraries.value = found })
  getDbPathInfo().then((info) => {
    if (info?.exists) dbPath.value = info.path
    if (info) devInput.value = info.path
  })
})

async function pickDbPath() {
  const previous = (await getDbPathInfo())?.path ?? ''
  devError.value = ''
  let picked: string | null
  try {
    picked = await pickDbPathWithDialog({ throwSaveErrors: true })
  } catch (err) {
    devError.value = err instanceof Error && /not found/i.test(err.message)
      ? t('settings.db.notFound')
      : t('settings.db.saveFailed')
    return
  }
  if (!picked) return
  dbPath.value = picked
  await onDbPathChanged(previous, picked)
}

/** Switches to a database, or to the one in a folder (the service looks inside it). */
async function switchTo(p: string) {
  if (!p || isSwitching.value) return
  isSwitching.value = true
  devError.value = ''
  try {
    // Asked BEFORE the switch: the service is the authority on the path in use.
    const previous = (await getDbPathInfo())?.path ?? ''
    const saved = await setDbPath(p)
    dbPath.value = saved
    await onDbPathChanged(previous, saved)
  } catch (err) {
    devError.value = err instanceof Error && /not found/i.test(err.message)
      ? t('settings.db.notFound')
      : t('settings.db.saveFailed')
  } finally {
    isSwitching.value = false
  }
}

const applyDevPath = () => switchTo(devInput.value.trim())

function chooseLibrary(library: FoundSeforimLibrary) {
  if (!library.current) void switchTo(library.path)
}

// A portable Otzaria is not in any known place: the user points at its folder.
async function pickPortableFolder() {
  const folder = await pickFolder(t('settings.db.portable'))
  if (folder) await switchTo(folder)
}

// Downloads Otzaria's library into the app's own folder (service + Core); the page reloads
// once the database is in place.
const libraryDownload = useSeforimLibraryDownload()

// A library downloaded by hand (from the website): the user picks the file, the service
// unpacks it into the same place a download goes, and the page reloads the same way.
async function importLibraryFile() {
  const path = await pickLibraryArchivePath()
  if (path) await libraryDownload.importArchive(path)
}
</script>

<template>
  <button
    v-for="library in libraries"
    :key="library.path"
    class="db-pick-card"
    :class="{ 'is-current': library.current }"
    data-testid="library-found"
    :aria-pressed="library.current"
    :disabled="isSwitching"
    :title="library.path"
    @click="chooseLibrary(library)"
  >
    <IconCheckmark20Regular v-if="library.current" class="db-card-icon" />
    <IconLibrary20Regular v-else class="db-card-icon" />
    <span class="db-card-name">{{ $t(`settings.db.app.${library.app}`) }}</span>
    <span class="db-card-path">{{ library.path }}</span>
  </button>
  <button
    v-if="!dbPath"
    class="db-pick-card"
    :disabled="libraryDownload.isRunning.value"
    @click="libraryDownload.start()"
  >
    <IconArrowDownload20Regular class="db-card-icon" />
    <span class="db-card-path placeholder">
      {{ libraryDownload.statusText.value || $t('settings.db.downloadLibrary') }}
    </span>
  </button>
  <button
    v-if="!dbPath"
    class="db-pick-card"
    data-testid="library-import"
    :disabled="libraryDownload.isRunning.value"
    @click="importLibraryFile"
  >
    <IconArchive20Regular class="db-card-icon" />
    <span class="db-card-path placeholder">{{ $t('settings.db.importLibrary') }}</span>
  </button>
  <button class="db-pick-card" data-testid="library-portable" :disabled="isSwitching" @click="pickPortableFolder">
    <IconFolderOpen20Regular class="db-card-icon" />
    <span class="db-card-path placeholder">{{ $t('settings.db.portable') }}</span>
  </button>
  <button class="db-pick-card" :disabled="isSwitching" @click="pickDbPath">
    <IconFolderOpen20Regular class="db-card-icon" />
    <span class="db-card-path" :class="{ placeholder: !dbPath || isListedInUse }">
      {{ isListedInUse ? $t('settings.db.pick') : dbPath || $t('settings.db.pick') }}
    </span>
  </button>
    <div class="db-pick-card db-dev-row">
      <IconFolderOpen20Regular class="db-card-icon" />
      <input
        v-model="devInput"
        class="db-dev-input"
        :placeholder="$t('settings.db.devPlaceholder')"
        spellcheck="false"
        @keydown.enter="applyDevPath"
      />
      <button class="db-dev-apply" @click="applyDevPath">{{ $t('settings.ok') }}</button>
    </div>
    <MessageBanner v-if="devError" class="db-dev-error" :message="devError" @dismiss="devError = ''" />
    <p v-if="dbPath && !isListedInUse && !devError" class="db-dev-ok">✓ {{ dbPath }}</p>
</template>

<style scoped>
.db-pick-card {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 0 10px;
  height: 32px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s;
}
.db-pick-card + .db-pick-card {
  margin-top: 8px;
}
.db-pick-card:hover {
  border-color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 6%, transparent);
}

.db-pick-card.is-current {
  border-color: var(--accent-color);
}
.db-card-name {
  flex-shrink: 0;
  font-size: 12px;
}

.db-card-icon {
  flex-shrink: 0;
  color: var(--text-secondary);
}

.db-card-path {
  flex: 1;
  font-size: 11px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: ltr;
  text-align: end;
  min-width: 0;
}
.db-card-path.placeholder {
  text-align: start;
  font-style: italic;
}

.db-dev-row {
  cursor: default;
}
.db-dev-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 11px;
  direction: ltr;
  text-align: end;
}
.db-dev-apply {
  flex-shrink: 0;
  padding: 2px 10px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 11px;
  cursor: pointer;
}
.db-dev-apply:hover {
  border-color: var(--accent-color);
}
.db-dev-error {
  margin-top: 6px;
}
.db-dev-ok {
  overflow-wrap: anywhere;
  margin: 6px 2px 0;
  font-size: 11px;
  color: var(--text-secondary);
  direction: ltr;
  text-align: end;
}
</style>
