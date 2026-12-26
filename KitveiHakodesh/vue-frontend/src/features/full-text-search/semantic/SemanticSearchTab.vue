<script setup lang="ts">
/**
 * The search options' "Search by meaning" tab (being on it is the meaning mode): only what the user acts on -
 * whether search by meaning is ready, download / update with progress, remove, and grading consent. Where the
 * pack is found (in place beside the library, or our folder) is Core's (semanticStatus); the tab only asks.
 */
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import {
  semanticStatus, semanticCheckUpdates, semanticInstall, semanticCancelInstall, semanticRemove, semanticProgressStream, semanticSetConsent, semanticSendFeedback, semanticDeleteFeedback,
  semanticFolderCheck, semanticFolderInstall,
  type SemanticSearchStatus, type SemanticPackProgress, type SemanticFolderPlan,
} from '@/webview-host/semanticApi'
import { listAdditionalLibraries } from '@/webview-host/seforimApi'
import { useSettingsStore } from '@/stores/settingsStore'

/** The pack was deleted: the page goes back to search by words. */
const emit = defineEmits<{ removed: [] }>()
const { t } = useI18n()
const hostWindow = useHostWindow()
const settings = useSettingsStore()

const status = ref<SemanticSearchStatus | null>(null)
const progress = ref<SemanticPackProgress | null>(null)
const message = ref('')
const removeMessage = ref('')
const busy = computed(() => ['listing', 'busyElsewhere', 'downloading', 'verifying', 'unpacking'].includes(progress.value?.phase ?? ''))

function mb(bytes: number): string {
  if (bytes < 0) return '?'
  return bytes >= 1 << 30 ? `${(bytes / (1 << 30)).toFixed(2)} GB` : `${Math.round(bytes / (1 << 20))} MB`
}

const checking = ref(false)
async function refresh(check = false) {
  if (check) checking.value = true
  try {
    status.value = check ? await semanticCheckUpdates() : await semanticStatus()
    if (check && status.value.checkErrorCode) console.warn('[SemanticSearchTab] check failed:', status.value.checkErrorCode, status.value.checkError)
  }
  catch (err) { console.error('[SemanticSearchTab] status failed:', err) }
  finally { if (check) checking.value = false }
}

const abort = new AbortController()
onScopeDispose(() => abort.abort())
async function watchProgress() {
  try {
    for await (const p of semanticProgressStream(abort.signal)) {
      const was = progress.value?.phase
      progress.value = p
      if (p.phase === 'failed' && was !== p.phase) console.error('[SemanticSearchTab] install failed:', p.errorCode, p.error)
      if (was !== p.phase && ['installed', 'staged', 'failed', 'uptodate', 'none', 'cancelled', 'damaged'].includes(p.phase)) await refresh()
    }
  } catch { /* stream closed */ }
}

/** Added libraries exist: their books are outside search by meaning (Otzaria's vectors cover the main library only). */
const hasExtraLibraries = ref(false)
async function checkExtraLibraries() {
  try { hasExtraLibraries.value = (await listAdditionalLibraries()).length > 0 }
  catch (err) { console.error('[SemanticSearchTab] listAdditionalLibraries failed:', err) }
}

onMounted(() => {
  // Local status first (instant), then the network update check, which can take a minute behind a slow filter.
  void refresh().then(() => refresh(true))
  void checkExtraLibraries()
  void watchProgress()
})

const offerDownload = computed(() => !!status.value && !status.value.unsupported && !busy.value
  && !!status.value.availableTag && status.value.updateAvailable)
/** A damaged pack: "download it again here" only when a download is there to press. */
const problemText = computed(() => {
  const code = status.value?.pack.problemCode
  if (!status.value?.pack.problem || !code) return ''
  return t(`fullTextSearch.semantic.problem.${code === 'packDamaged' && offerDownload.value ? 'packDamagedOffer' : code}`)
})
const downloadBytes = computed(() => status.value?.updateBytes || status.value?.availableBytes || 0)
const phaseText = computed(() => {
  const p = progress.value
  if (!p || !p.phase || p.phase === 'idle') return ''
  if (p.phase === 'failed') return t(`fullTextSearch.semantic.folder.error.${p.errorCode || 'failed'}`)
  return t(`fullTextSearch.semantic.phase.${p.phase}`)
})
/** While downloading: "45% · 120 MB / 900 MB"; verifying / unpacking: the phase. */
const progressText = computed(() => {
  const p = progress.value
  if (!p || p.phase !== 'downloading' || p.total <= 0) return phaseText.value
  return `${percent.value}% · ${mb(p.done)} / ${mb(p.total)}`
})
const percent = computed(() => progress.value && progress.value.total > 0 ? Math.floor(100 * progress.value.done / progress.value.total) : 0)

async function download() { progress.value = await semanticInstall() }
async function cancel() { progress.value = await semanticCancelInstall() }

/** Install from a folder (Otzaria's mirror tool, or Pardes's pack for a Pardes / Zayit library): pick, show the engine's plan, then install with the same progress. */
const folderPlan = ref<SemanticFolderPlan | null>(null)
const folderChecking = ref(false)
async function pickFolder() {
  folderChecking.value = true
  try {
    const plan = await semanticFolderCheck(t(`fullTextSearch.semantic.folder.pickTitle.${status.value?.folderInstall}`))
    if (plan.error) console.error('[SemanticSearchTab] folder check:', plan.errorCode, plan.error)
    folderPlan.value = plan.mirrorDir ? plan : null
  } catch (err) { console.error('[SemanticSearchTab] folder check failed:', err) }
  finally { folderChecking.value = false }
}
const folderPlanText = computed(() => {
  const p = folderPlan.value
  if (!p) return ''
  if (p.errorCode) return t(p.errorCode === 'failed' ? 'fullTextSearch.semantic.folder.unreadable' : `fullTextSearch.semantic.folder.error.${p.errorCode}`)
  if (p.upToDate) return t('fullTextSearch.semantic.folder.upToDate')
  if (p.pack) return t('fullTextSearch.semantic.folder.planPack', { n: p.pack, size: mb(p.bytes) })
  return t('fullTextSearch.semantic.folder.plan', { n: p.releases.length, size: mb(p.bytes), model: p.modelLabel })
})
async function installFromFolder() {
  const p = folderPlan.value
  if (!p?.ok) return
  folderPlan.value = null
  progress.value = await semanticFolderInstall(p.mirrorDir)
}

async function remove() {
  if (!status.value) return
  if (!hostWindow.confirm(t('fullTextSearch.semantic.removeConfirm', { size: mb(status.value.removableBytes) }))) return
  const r = await semanticRemove()
  if (r.errorCode) console.error('[SemanticSearchTab] remove failed:', r.errorCode, r.error)
  else emit('removed')
  removeMessage.value = r.errorCode ? t(`fullTextSearch.semantic.removeError.${r.errorCode}`) : t('fullTextSearch.semantic.removed', { size: mb(r.freed) })
  await refresh()
}

async function setConsent(consent: boolean) {
  const f = await semanticSetConsent(consent, status.value?.feedback.publish ?? false)
  if (status.value) status.value.feedback = f
}
async function send() {
  const r = await semanticSendFeedback()
  if (r.errorCode) console.error('[SemanticSearchTab] sending failed:', r.error)
  message.value = r.errorCode ? t(`fullTextSearch.semantic.feedbackError.${r.errorCode}`) : t('fullTextSearch.semantic.sent', { n: r.sent })
  await refresh()
}
async function deleteSent() {
  const r = await semanticDeleteFeedback()
  if (r.errorCode) console.error('[SemanticSearchTab] deleting what was sent failed:', r.error)
  message.value = r.errorCode ? t(`fullTextSearch.semantic.feedbackError.${r.errorCode}`) : ''
  await refresh()
}
</script>

<template>
  <div class="semantic-tab">
    <div class="section combined">
      <label class="row"><input v-model="settings.searchCombined" type="checkbox" /> {{ t('fullTextSearch.combined.mode') }}</label>
      <div class="dim">{{ t('fullTextSearch.combined.modeHint') }}</div>
    </div>
    <div v-if="checking && !busy" class="dim">{{ t('fullTextSearch.semantic.checking') }}</div>
    <template v-if="status">
      <div v-if="status.unsupported" class="warn">{{ t(`fullTextSearch.semantic.unsupported.${status.unsupported}`) }}</div>
      <div v-else-if="problemText" class="warn">{{ problemText }}</div>
      <div v-if="status.vectorsBehind" class="warn">{{ t('fullTextSearch.semantic.vectorsBehind', { vectors: status.pack.packLibrary, library: status.pack.dbLibrary }) }}</div>
      <div v-if="status.checkErrorCode && !busy && !checking" class="dim">{{ t(`fullTextSearch.semantic.checkError.${status.checkErrorCode}`) }}</div>
      <div v-if="hasExtraLibraries && !status.unsupported" class="warn">{{ t('fullTextSearch.semantic.extraLibrariesNote') }}</div>

      <!-- Downloading: centered like the HebrewBooks download (PdfReaderPage): status, bar, cancel. -->
      <div v-if="busy" class="download">
        <span class="progress">{{ progressText }}</span>
        <div class="bar"><div class="fill" :style="{ width: percent + '%' }" /></div>
        <div class="buttons"><button @click="cancel">{{ t('fullTextSearch.semantic.cancel') }}</button></div>
      </div>
      <template v-else>
        <div class="buttons">
          <button v-if="offerDownload" class="primary" @click="download">
            {{ t(status.pack.fits ? 'fullTextSearch.semantic.update' : 'fullTextSearch.semantic.download', { size: mb(downloadBytes) }) }}
          </button>
          <button v-if="status.canRemove" @click="remove">{{ t('fullTextSearch.semantic.remove', { size: mb(status.removableBytes) }) }}</button>
        </div>
        <div v-if="phaseText" class="progress">{{ phaseText }}</div>
      </template>
      <div v-if="removeMessage" class="dim">{{ removeMessage }}</div>

      <div v-if="!busy && status.folderInstall" class="section">
        <div class="dim">{{ t(status.folderInstall === 'pardes' ? 'fullTextSearch.semantic.folder.helpPack' : 'fullTextSearch.semantic.folder.help') }}</div>
        <div class="buttons">
          <button :disabled="folderChecking" @click="pickFolder">{{ t('fullTextSearch.semantic.folder.button') }}</button>
          <button v-if="folderPlan?.ok" class="primary" @click="installFromFolder">
            {{ t('fullTextSearch.semantic.folder.install', { size: mb(folderPlan.bytes) }) }}
          </button>
        </div>
        <div v-if="folderPlanText" :class="folderPlan?.errorCode ? 'warn' : 'dim'">{{ folderPlanText }}</div>
      </div>

      <div v-if="status.pack.fits" class="section">
        <label class="row"><input type="checkbox" :checked="status.feedback.consent"
               @change="setConsent(($event.target as HTMLInputElement).checked)" />
          {{ t('fullTextSearch.semantic.consent') }}</label>
        <div v-if="status.feedback.consent && status.feedback.unsent" class="buttons">
          <button @click="send">{{ t('fullTextSearch.semantic.send', { n: status.feedback.unsent }) }}</button>
        </div>
        <div v-if="status.feedback.lastSentAt" class="buttons">
          <button @click="deleteSent">{{ t('fullTextSearch.semantic.deleteSent') }}</button>
        </div>
        <div v-if="message" class="dim">{{ message }}</div>
      </div>

    </template>
  </div>
</template>

<style scoped>
.semantic-tab { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px 10px; flex: 1 0 auto; overflow-y: auto; font-size: 13px; }
.row { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.dim { color: var(--text-secondary); font-size: 12px; }
.section { display: flex; flex-direction: column; gap: 4px; border-top: 1px solid var(--border-color); padding-top: 8px; }
.warn { color: var(--warning-color, #b45309); font-size: 12px; }
.buttons { display: flex; gap: 6px; flex-wrap: wrap; }
/* The options tab's controls (FullTextSearchOptionsPanel .toggle-btn): the search bar's pill height, 8px corners, 12px text. */
.buttons button { height: var(--page-search-height, 28px); padding: 0 10px; font-size: 12px; border: 1px solid transparent; border-radius: 8px; background: var(--hover-bg); color: var(--text-primary); cursor: pointer; white-space: nowrap; }
.buttons button:hover:not(:disabled):not(.primary) { background: color-mix(in srgb, var(--text-primary) 10%, transparent); }
.buttons button.primary { background: var(--accent-color); color: #fff; border-color: var(--accent-color); }
.buttons button:disabled { opacity: 0.5; cursor: default; }
.progress { font-size: 12px; }
.download { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
.download .progress { color: var(--text-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.bar { width: 100%; max-width: 240px; height: 4px; background: var(--border-color); border-radius: 2px; overflow: hidden; }
.fill { height: 100%; background: var(--accent-color); border-radius: 2px; }
/* Combined search comes first: its line under it. */
.section.combined { border-top: none; padding-top: 0; border-bottom: 1px solid var(--border-color); padding-bottom: 8px; }
</style>
