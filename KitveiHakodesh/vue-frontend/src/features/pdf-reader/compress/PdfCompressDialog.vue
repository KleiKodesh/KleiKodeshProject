<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { usePdfCompress } from './usePdfCompress'

/** Lossless compression of one PDF or a folder of PDFs: background progress, then a report of the
 *  size before and after. Results already replaced their files (each one verified by pdf.js);
 *  "Keep" deletes the backups, "Undo" puts the originals back. */
const props = defineProps<{ paths: string[] }>()
const emit = defineEmits<{ close: [changed: boolean] }>()
const { t } = useI18n()
const hostWindow = useHostWindow()
const c = usePdfCompress(() => hostWindow.document)

onMounted(() => { void c.run(props.paths) })

const finished = computed(() => c.rows.value.filter((r) => r.state !== 'waiting' && r.state !== 'compressing' && r.state !== 'verifying').length)
const current = computed(() => c.rows.value.find((r) => r.state === 'compressing' || r.state === 'verifying'))
const totals = computed(() => {
  const before = c.rows.value.reduce((s, r) => s + r.originalBytes, 0)
  const after = c.rows.value.reduce((s, r) => s + (r.state === 'done' ? r.resultBytes : r.originalBytes), 0)
  return { before, after, percent: before ? (100 * (before - after)) / before : 0 }
})
const anyCommitted = computed(() => c.rows.value.some((r) => r.committed))

function size(bytes: number): string {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}
function noteText(note?: string): string {
  return note ? t(`pdfReader.compress.note.${note}`) : ''
}
async function keep() { await c.confirmAll(); emit('close', true) }
async function undo() { await c.undoAll(); emit('close', false) }
function close() {
  if (c.running.value) c.cancel()
  else emit('close', anyCommitted.value)
}
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div class="compress-backdrop" @click.self="close">
      <div class="compress-dialog" role="dialog" :aria-label="t('pdfReader.compress.title')">
        <h3>{{ t('pdfReader.compress.title') }}</h3>
        <p class="hint">{{ t('pdfReader.compress.lossless') }}</p>

        <div v-if="c.running.value" class="progress">
          <div>{{ t('pdfReader.compress.progress', { done: finished, total: c.rows.value.length }) }}</div>
          <div v-if="current" class="current">
            {{ current.name }} —
            {{ current.state === 'verifying'
              ? (c.verifyPage.value ? t('pdfReader.compress.verifyingPage', c.verifyPage.value) : t('pdfReader.compress.verifying'))
              : t('pdfReader.compress.compressing') }}
          </div>
          <div class="bar"><div class="fill" :style="{ width: `${(100 * finished) / Math.max(1, c.rows.value.length)}%` }" /></div>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{{ t('pdfReader.compress.file') }}</th>
                <th>{{ t('pdfReader.compress.before') }}</th>
                <th>{{ t('pdfReader.compress.after') }}</th>
                <th>{{ t('pdfReader.compress.saved') }}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in c.rows.value" :key="r.path" :class="r.state" :title="r.detail ? `${r.path}\n${r.detail}` : r.path">
                <td class="name">{{ r.name }}</td>
                <td>{{ r.originalBytes ? size(r.originalBytes) : '' }}</td>
                <td>{{ r.state === 'done' ? size(r.resultBytes) : '' }}</td>
                <td>{{ r.state === 'done' ? `${r.savedPercent.toFixed(1)}%` : '' }}</td>
                <td class="note">{{ r.state === 'done' ? t('pdfReader.compress.note.done') : noteText(r.note) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="!c.running.value" class="total">
          {{ t('pdfReader.compress.total', { before: size(totals.before), after: size(totals.after), percent: totals.percent.toFixed(1) }) }}
        </div>

        <div class="buttons">
          <template v-if="c.running.value">
            <button @click="c.cancel()">{{ t('pdfReader.compress.stop') }}</button>
          </template>
          <template v-else-if="anyCommitted">
            <button class="primary" @click="keep">{{ t('pdfReader.compress.keep') }}</button>
            <button @click="undo">{{ t('pdfReader.compress.undo') }}</button>
          </template>
          <button v-else @click="emit('close', false)">{{ t('pdfReader.compress.close') }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.compress-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.25);
}
.compress-dialog {
  width: min(640px, 92vw);
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  font-size: 13px;
  background: var(--bg-toolbar);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
h3 { margin: 0; font-size: 15px; }
.hint { margin: 0; opacity: 0.75; }
.current { opacity: 0.8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar { height: 3px; margin-top: 6px; border-radius: 2px; background: color-mix(in srgb, var(--border-color) 60%, transparent); }
.fill { height: 100%; background: var(--accent-color); transition: width 150ms ease; }
.table-wrap { overflow: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 3px 6px; text-align: start; white-space: nowrap; }
th { font-weight: 600; border-bottom: 1px solid var(--border-color); }
td.name { max-width: 260px; overflow: hidden; text-overflow: ellipsis; }
tr.failed td.note { color: var(--error-color, #c42b1c); }
tr.skipped td, tr.waiting td { opacity: 0.7; }
.total { font-weight: 600; }
.buttons { display: flex; gap: 8px; justify-content: flex-end; }
.buttons button { padding: 4px 14px; border: 1px solid var(--border-color); border-radius: 4px; }
.buttons button.primary { background: var(--accent-color); color: var(--text-on-accent, #fff); border-color: var(--accent-color); }
</style>
