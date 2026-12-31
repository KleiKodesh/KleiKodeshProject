<script setup lang="ts">
/** The compression run in a small box at the window's bottom corner: how far it is and Stop, then the result with Keep and Undo. */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { statusStackOf } from '@/composables/statusStack'
import { pdfCompressRun as run } from './pdfCompressRun'

const { t } = useI18n()
const stack = statusStackOf(useHostWindow().document)
const { rows, running, isStopped, settling, refused, frame, finished, current, kept, percent } = run
const detailsOpen = ref(false)

const single = computed(() => (rows.value.length === 1 ? rows.value[0]! : null))
const totals = computed(() => {
  const done = rows.value.filter((row) => row.state === 'done')
  const before = done.reduce((sum, row) => sum + row.originalBytes, 0), after = done.reduce((sum, row) => sum + row.resultBytes, 0)
  return { count: done.length, before: size(before), after: size(after), percent: before ? ((100 * (before - after)) / before).toFixed(0) : '0' }
})
const doing = computed(() => {
  const said = frame.value
  const text = !said || said.phase === '' || said.phase === 'Waiting' ? t('pdfReader.compress.starting')
    : said.phase === 'Writing' ? t('pdfReader.compress.writing')
    : t(said.phase === 'Checking' ? 'pdfReader.compress.verifyingPage' : 'pdfReader.compress.compressingPage', { page: said.page, pages: said.pages })
  return rows.value.length > 1 ? `${text} (${t('pdfReader.compress.fileOf', { file: finished.value + 1, total: rows.value.length })})` : text
})
const outcome = computed(() => {
  if (refused.value) return t(`pdfReader.compress.note.${refused.value}`)
  if (totals.value.count) return t('pdfReader.compress.saving', totals.value)
  if (isStopped.value) return t('pdfReader.compress.stopped')
  return single.value?.note ? t(`pdfReader.compress.note.${single.value.note}`) : t('pdfReader.compress.nothing')
})
const heading = computed(() => single.value?.name ?? t('pdfReader.compress.filesDone', { done: totals.value.count, total: rows.value.length }))

/** Set apart left to right: the number stays before its unit in a Hebrew line. */
function size(bytes: number): string {
  return `\u2066${bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`}\u2069`
}
</script>

<template>
  <Teleport :to="stack">
    <div class="status-box compress-status" role="status">
      <template v-if="running">
        <div class="line">
          <span class="name" :title="current?.path">{{ t('pdfReader.compress.running', { name: current?.name ?? '' }) }}</span>
          <button :disabled="isStopped" @click="run.stop()">{{ t('pdfReader.compress.stop') }}</button>
        </div>
        <span>{{ doing }}</span>
        <div class="bar"><div class="fill" :style="{ width: `${percent}%` }" /></div>
      </template>
      <template v-else>
        <span class="name" :title="single?.path">{{ heading }}</span>
        <span>{{ outcome }}</span>
        <div v-if="detailsOpen" class="details">
          <table>
            <thead>
              <tr>
                <th>{{ t('pdfReader.compress.file') }}</th>
                <th>{{ t('pdfReader.compress.before') }}</th>
                <th>{{ t('pdfReader.compress.after') }}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.path" :class="row.state" :title="row.detail ? `${row.path}\n${row.detail}` : row.path">
                <td class="name">{{ row.name }}</td>
                <td class="size">{{ row.originalBytes ? size(row.originalBytes) : '' }}</td>
                <td class="size">{{ row.state === 'done' ? size(row.resultBytes) : '' }}</td>
                <td>{{ row.note ? t(`pdfReader.compress.note.${row.note}`) : '' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="buttons">
          <template v-if="kept.length">
            <button class="primary" :disabled="settling" @click="run.keep()">{{ t('pdfReader.compress.keep') }}</button>
            <button :disabled="settling" @click="run.undo()">{{ t('pdfReader.compress.undo') }}</button>
          </template>
          <button v-if="!kept.length || refused" :disabled="settling" @click="run.close()">{{ t('pdfReader.compress.close') }}</button>
          <button :aria-expanded="detailsOpen" @click="detailsOpen = !detailsOpen">{{ t('pdfReader.compress.details') }}</button>
        </div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.compress-status {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 320px;
  padding: 8px 10px 8px 12px;
}
.line { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.bar { height: 3px; border-radius: 2px; overflow: hidden; background: color-mix(in srgb, var(--border-color) 60%, transparent); }
.fill { height: 100%; background: var(--accent-color); transition: width 150ms ease; }
.details { max-height: 40vh; overflow: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 2px 4px; text-align: start; }
td.size { white-space: nowrap; }
td.name { max-width: 110px; font-weight: normal; }
tr.failed { color: var(--status-danger); }
.buttons { display: flex; gap: 6px; }
button { flex-shrink: 0; padding: 3px 10px; border: 1px solid var(--border-color); border-radius: 4px; }
button:disabled { opacity: 0.5; }
button.primary { background: var(--accent-color); color: var(--text-on-accent, #fff); border-color: var(--accent-color); }
</style>
