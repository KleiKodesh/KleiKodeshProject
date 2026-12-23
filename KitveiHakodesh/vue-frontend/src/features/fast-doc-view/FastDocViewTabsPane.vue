<script setup lang="ts">
/**
 * The Tabs tab of the text dialog (FastDocViewTextDialog), as LibreOffice's Tabs page (cui/source/tabpages/tabstpge.cxx): the stops in order; a position
 * typed and Set adds one or changes the one there (NewHdl_Impl), alignment and leader change the chosen one at once (TabTypeCheckHdl_Impl), Clear takes
 * it away and chooses its neighbour (DelHdl_Impl), Clear All (DelAllHdl_Impl). OK also sets a position typed and not set yet (FillItemSet).
 * `changes`: every stop, as the edit names them; undefined when nothing changed, null while the position is not one.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FastDocViewParagraphLooks } from '@/webview-host/notebooksApi'

const props = defineProps<{ looks: FastDocViewParagraphLooks }>()
const { t } = useI18n()

const TWIPS_PER_CM = 1440 / 2.54
/** Word refuses a file with more (LibreOffice docxattributeoutput.cxx ParaTabStop). */
const MOST = 64
const ALIGNMENTS = ['left', 'center', 'right', 'decimal', 'bar']
const LEADERS = ['none', 'dot', 'hyphen', 'underscore', 'heavy', 'middleDot']
interface Stop { position: number; alignment: string; leader: string }

const cm = (twips: number) => Math.round(twips / TWIPS_PER_CM * 100) / 100
const textOf = (stops: readonly Stop[]) => stops.map((stop) => `${stop.position}:${stop.alignment}:${stop.leader}`).join(',')
const initial = props.looks.tabStops.join(',')
const stops = ref<Stop[]>(props.looks.tabStops.map((text) => {
  const [position, alignment, leader] = text.split(':') as [string, string, string]
  return { position: Number(position), alignment, leader }
}))
const chosen = ref<Stop | null>(stops.value[0] ?? null)
const typed = ref<number | ''>(chosen.value ? cm(chosen.value.position) : '')
const alignment = ref(chosen.value?.alignment ?? 'left')
const leader = ref(chosen.value?.leader ?? 'none')

const isPosition = computed(() => typed.value === '' || (Number.isFinite(typed.value) && Math.abs(typed.value * TWIPS_PER_CM) <= 31680))
/** The stop at the typed position: the same to the hundredth of a centimetre shown. */
const there = computed(() => typed.value === '' ? undefined : stops.value.find((stop) => cm(stop.position) === typed.value))
const isNew = computed(() => typed.value !== '' && isPosition.value && !there.value && stops.value.length < MOST)

function choose(stop: Stop | null) {
  chosen.value = stop
  typed.value = stop ? cm(stop.position) : ''
  if (stop) [alignment.value, leader.value] = [stop.alignment, stop.leader]
}
function withTyped(): Stop[] {
  if (!isNew.value) return stops.value
  return [...stops.value, { position: Math.round((typed.value as number) * TWIPS_PER_CM), alignment: alignment.value, leader: leader.value }].sort((a, b) => a.position - b.position)
}
function set() {
  if (!isNew.value) return
  stops.value = withTyped()
  choose(there.value ?? null)
}
function change() {
  if (there.value) [there.value.alignment, there.value.leader] = [alignment.value, leader.value]
}
function clear() {
  const at = there.value ? stops.value.indexOf(there.value) : -1
  if (at < 0) return
  stops.value.splice(at, 1)
  choose(stops.value[Math.min(at, stops.value.length - 1)] ?? null)
}
function clearAll() {
  stops.value = []
  choose(null)
}
const changes = computed<string | null | undefined>(() => {
  if (!isPosition.value) return null
  // a 0 typed and not set makes no stop (FillItemSet), Set does
  const text = textOf(typed.value === 0 ? stops.value : withTyped())
  return text === initial ? undefined : text
})
defineExpose({ changes })
</script>

<template>
  <div class="tabs-dialog" data-test="tabs-dialog">
    <fieldset class="section">
      <legend>{{ t('fastDocView.paragraphGroup.tabs.stops') }}</legend>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.tabs.position') }}</span>
        <input v-model.number="typed" :class="{ invalid: !isPosition }" type="number" step="0.5" data-test="tabs-position" @keydown.enter.stop.prevent="isNew ? set() : undefined" /><span class="unit">{{ t('fastDocView.paragraphGroup.dialog.cm') }}</span>
      </label>
      <div class="stops" role="listbox" :aria-label="t('fastDocView.paragraphGroup.tabs.stops')">
        <button
          v-for="stop in stops" :key="stop.position" type="button" role="option" class="stop" :class="{ selected: stop === there }" :aria-selected="stop === there" data-test="tabs-stop"
          @click="choose(stop)" @keydown.enter.stop
        ><span>{{ cm(stop.position) }} {{ t('fastDocView.paragraphGroup.dialog.cm') }}</span><span>{{ ALIGNMENTS.includes(stop.alignment) ? t(`fastDocView.paragraphGroup.tabs.alignments.${stop.alignment}`) : '' }}</span></button>
      </div>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.alignment') }}</span>
        <select v-model="alignment" data-test="tabs-alignment" @change="change">
          <option v-for="one in ALIGNMENTS" :key="one" :value="one">{{ t(`fastDocView.paragraphGroup.tabs.alignments.${one}`) }}</option>
        </select>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.tabs.leader') }}</span>
        <select v-model="leader" data-test="tabs-leader" @change="change">
          <option v-for="one in LEADERS" :key="one" :value="one">{{ t(`fastDocView.paragraphGroup.tabs.leaders.${one}`) }}</option>
        </select>
      </label>
      <div class="row">
        <button type="button" class="act" :disabled="!isNew" data-test="tabs-set" @click="set" @keydown.enter.stop>{{ t('fastDocView.paragraphGroup.tabs.set') }}</button>
        <button type="button" class="act" :disabled="!there" data-test="tabs-clear" @click="clear" @keydown.enter.stop>{{ t('fastDocView.paragraphGroup.tabs.clear') }}</button>
        <button type="button" class="act" :disabled="!stops.length" data-test="tabs-clear-all" @click="clearAll" @keydown.enter.stop>{{ t('fastDocView.paragraphGroup.tabs.clearAll') }}</button>
      </div>
    </fieldset>
    <div class="default">{{ t('fastDocView.paragraphGroup.tabs.default', { distance: cm(looks.defaultTabStop) }) }}</div>
  </div>
</template>

<style scoped>
.tabs-dialog { display: flex; flex-direction: column; gap: 8px; font-size: 12px; }
.section { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--border-color); border-radius: 4px; padding: 4px 8px 8px; }
.row { display: flex; align-items: center; gap: 6px; }
.row-label { flex: 0 0 110px; }
.unit { flex: 0 0 24px; opacity: 0.8; }
.row input.invalid { border-color: var(--danger-color, #c42b1c) !important; }
.row select, .row input[type='number'] {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
}
.row select:disabled, .row input:disabled { opacity: 0.5; }
.stops { height: 150px; overflow-y: auto; border: 1px solid var(--border-color); border-radius: 4px; }
.stop { display: flex; justify-content: space-between; width: 100%; padding: 3px 8px; border: 0; background: none; color: inherit; font: inherit; text-align: start; }
.stop.selected { background: color-mix(in srgb, var(--accent-color) 20%, transparent); }
.act { flex: 1; height: 26px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-primary); color: var(--text-primary); font: inherit; }
.act:disabled { opacity: 0.5; }
.default { opacity: 0.8; }
</style>
