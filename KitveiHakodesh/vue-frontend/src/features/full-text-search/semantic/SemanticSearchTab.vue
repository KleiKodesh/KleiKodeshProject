<script setup lang="ts">
/**
 * The search options' "Semantic search" tab: the switch (search by meaning), the library and the pack that
 * fits it (found in place — Pardes's own folders beside its library — or downloaded into our folder), the
 * download / update with progress, size and free space, and grading consent. Everything shown comes from
 * Core (semanticStatus); the tab only asks.
 */
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import {
  semanticStatus, semanticCheckUpdates, semanticInstall, semanticCancelInstall, semanticPickFolder,
  semanticResetFolder, semanticRemove, semanticProgressStream, semanticSetConsent, semanticSendFeedback, semanticDeleteFeedback,
  type SemanticSearchStatus, type SemanticPackProgress,
} from '@/webview-host/semanticApi'

const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()
const hostWindow = useHostWindow()
const { searchSemantic } = storeToRefs(useSettingsStore())

const status = ref<SemanticSearchStatus | null>(null)
const progress = ref<SemanticPackProgress | null>(null)
const message = ref('')
const removeMessage = ref('')
const busy = computed(() => ['listing', 'downloading', 'verifying', 'unpacking'].includes(progress.value?.phase ?? ''))

function mb(bytes: number): string {
  if (bytes < 0) return '?'
  return bytes >= 1 << 30 ? `${(bytes / (1 << 30)).toFixed(2)} GB` : `${Math.round(bytes / (1 << 20))} MB`
}

async function refresh(check = false) {
  try { status.value = check ? await semanticCheckUpdates() : await semanticStatus() }
  catch (err) { console.error('[SemanticSearchTab] status failed:', err) }
}

const abort = new AbortController()
onScopeDispose(() => abort.abort())
async function watchProgress() {
  try {
    for await (const p of semanticProgressStream(abort.signal)) {
      const was = progress.value?.phase
      progress.value = p
      if (was !== p.phase && ['installed', 'staged', 'failed', 'uptodate', 'none', 'cancelled'].includes(p.phase)) await refresh()
    }
  } catch { /* stream closed */ }
}

onMounted(() => {
  void refresh(true)
  void watchProgress()
})

const where = computed(() => status.value?.pack.source === 'library' ? t('fullTextSearch.semantic.whereLibrary') : t('fullTextSearch.semantic.whereApp'))
const canUse = computed(() => !!status.value?.pack.fits)
const offerDownload = computed(() => !!status.value && !status.value.unsupported && !busy.value
  && !!status.value.availableTag && status.value.updateAvailable)
const downloadBytes = computed(() => status.value?.updateBytes || status.value?.availableBytes || 0)
const phaseText = computed(() => {
  const p = progress.value
  if (!p || !p.phase || p.phase === 'idle') return ''
  return t(`fullTextSearch.semantic.phase.${p.phase}`, { error: p.error ?? '' })
})
const percent = computed(() => progress.value && progress.value.total > 0 ? Math.floor(100 * progress.value.done / progress.value.total) : 0)

function toggleUse(value: boolean) {
  searchSemantic.value = value
  emit('changed')
}

async function download() { progress.value = await semanticInstall() }
async function cancel() { progress.value = await semanticCancelInstall() }
async function pickFolder() { status.value = await semanticPickFolder() }
async function resetFolder() { status.value = await semanticResetFolder() }

async function remove() {
  if (!status.value) return
  if (!hostWindow.confirm(t('fullTextSearch.semantic.removeConfirm', { size: mb(status.value.pack.bytes) }))) return
  const r = await semanticRemove()
  if (r.error) console.error('[SemanticSearchTab] remove failed:', r.error)
  else if (searchSemantic.value) toggleUse(false)
  removeMessage.value = r.error || t('fullTextSearch.semantic.removed', { size: mb(r.freed) })
  await refresh()
}

async function setConsent(consent: boolean, publish: boolean) {
  const f = await semanticSetConsent(consent, publish)
  if (status.value) status.value.feedback = f
}
async function send() {
  const r = await semanticSendFeedback()
  message.value = r.error || t('fullTextSearch.semantic.sent', { n: r.sent })
  await refresh()
}
async function deleteSent() {
  const r = await semanticDeleteFeedback()
  message.value = r.error
  await refresh()
}
</script>

<template>
  <div class="semantic-tab">
    <label class="row use">
      <input type="checkbox" :checked="searchSemantic" :disabled="!canUse && !searchSemantic"
             @change="toggleUse(($event.target as HTMLInputElement).checked)" />
      <span>{{ t('fullTextSearch.semantic.use') }}</span>
    </label>
    <div class="hint">{{ t('fullTextSearch.semantic.useHint') }}</div>

    <template v-if="status">
      <div class="section">
        <div class="label">{{ t('fullTextSearch.semantic.library') }}</div>
        <div>{{ t(`fullTextSearch.semantic.kinds.${status.libraryKind}`) }}<span v-if="status.pack.dbLibrary" class="dim"> · {{ status.pack.dbLibrary }}</span></div>
      </div>

      <div v-if="status.unsupported" class="warn">{{ t(`fullTextSearch.semantic.unsupported.${status.unsupported}`) }}</div>

      <div class="section">
        <div class="label">{{ t('fullTextSearch.semantic.pack') }}</div>
        <div v-if="status.pack.fits">
          {{ t('fullTextSearch.semantic.installedHere', { where }) }}
          <div class="dim">#{{ status.pack.pack || '?' }} · {{ t('fullTextSearch.semantic.vectors', { n: status.pack.vectors.toLocaleString() }) }} · {{ mb(status.pack.bytes) }}</div>
        </div>
        <div v-else-if="status.pack.installed" class="warn">
          {{ t('fullTextSearch.semantic.notFit', { pack: status.pack.packLibrary || '?', db: status.pack.dbLibrary || '?' }) }}
        </div>
        <div v-else>{{ t('fullTextSearch.semantic.notInstalled') }}</div>
        <div v-if="status.pack.problem" class="warn">{{ status.pack.problem }}</div>
        <div v-if="status.availableTag" class="dim">{{ t('fullTextSearch.semantic.available', { tag: status.availableTag }) }}</div>
      </div>

      <div class="section">
        <div class="label">{{ t('fullTextSearch.semantic.folder') }}</div>
        <div class="path" :title="status.folder">{{ status.folder }} <span v-if="status.folderIsDefault" class="dim">{{ t('fullTextSearch.semantic.folderDefault') }}</span></div>
        <div class="dim">{{ t('fullTextSearch.semantic.free') }}: {{ mb(status.freeBytes) }}</div>
        <div class="buttons">
          <button :disabled="busy" @click="pickFolder">{{ t('fullTextSearch.semantic.chooseFolder') }}</button>
          <button v-if="!status.folderIsDefault" :disabled="busy" @click="resetFolder">{{ t('fullTextSearch.semantic.resetFolder') }}</button>
        </div>
      </div>

      <div class="section">
        <div class="buttons">
          <button v-if="offerDownload" class="primary" @click="download">
            {{ t(status.pack.fits ? 'fullTextSearch.semantic.update' : 'fullTextSearch.semantic.download', { size: mb(downloadBytes) }) }}
          </button>
          <button v-if="busy" @click="cancel">{{ t('fullTextSearch.semantic.cancel') }}</button>
          <button v-if="!busy" @click="refresh(true)">{{ t('fullTextSearch.semantic.check') }}</button>
          <button v-if="!busy && status.canRemove" @click="remove">{{ t('fullTextSearch.semantic.remove', { size: mb(status.pack.bytes) }) }}</button>
        </div>
        <div v-if="removeMessage" class="dim">{{ removeMessage }}</div>
        <div v-if="phaseText" class="progress">
          <span>{{ phaseText }}</span>
          <span v-if="progress && progress.total > 0 && busy"> {{ percent }}% · {{ mb(progress.done) }} / {{ mb(progress.total) }}</span>
          <div v-if="busy && progress && progress.total > 0" class="bar"><div class="fill" :style="{ width: percent + '%' }" /></div>
        </div>
      </div>

      <div class="section">
        <div class="label">{{ t('fullTextSearch.semantic.feedback') }}</div>
        <div class="hint">{{ t('fullTextSearch.semantic.feedbackHint') }}</div>
        <label class="row"><input type="checkbox" :checked="status.feedback.consent"
               @change="setConsent(($event.target as HTMLInputElement).checked, status!.feedback.publish)" />
          {{ t('fullTextSearch.semantic.consent') }}</label>
        <label class="row"><input type="checkbox" :checked="status.feedback.publish" :disabled="!status.feedback.consent"
               @change="setConsent(status!.feedback.consent, ($event.target as HTMLInputElement).checked)" />
          {{ t('fullTextSearch.semantic.publish') }}</label>
        <div class="buttons">
          <button :disabled="!status.feedback.consent || !status.feedback.unsent" @click="send">
            {{ t('fullTextSearch.semantic.send', { n: status.feedback.unsent }) }}</button>
          <button :disabled="!status.feedback.lastSentAt" @click="deleteSent">{{ t('fullTextSearch.semantic.deleteSent') }}</button>
        </div>
        <div v-if="message" class="dim">{{ message }}</div>
      </div>

      <div class="credit">{{ status.modelAttribution || t('fullTextSearch.semantic.credit') }}</div>
    </template>
  </div>
</template>

<style scoped>
.semantic-tab { display: flex; flex-direction: column; gap: 10px; padding: 12px; overflow-y: auto; font-size: 13px; }
.row { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.use { font-weight: 600; }
.hint, .dim { color: var(--text-secondary); font-size: 12px; }
.section { display: flex; flex-direction: column; gap: 4px; border-top: 1px solid var(--border-color); padding-top: 8px; }
.label { font-weight: 600; }
.warn { color: var(--warning-color, #b45309); font-size: 12px; }
.path { word-break: break-all; font-size: 12px; }
.buttons { display: flex; gap: 6px; flex-wrap: wrap; }
.buttons button { padding: 3px 10px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-primary); color: inherit; cursor: pointer; }
.buttons button.primary { background: var(--accent-color); color: var(--text-on-accent, #fff); border-color: var(--accent-color); }
.buttons button:disabled { opacity: 0.5; cursor: default; }
.progress { font-size: 12px; }
.bar { height: 4px; background: var(--border-color); border-radius: 2px; margin-top: 4px; }
.fill { height: 100%; background: var(--accent-color); border-radius: 2px; }
.credit { color: var(--text-secondary); font-size: 11px; border-top: 1px solid var(--border-color); padding-top: 8px; }
</style>
