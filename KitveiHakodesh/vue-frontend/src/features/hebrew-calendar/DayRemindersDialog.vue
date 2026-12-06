<script setup lang="ts">
// The picked day's reminders, as a dialog (the bell in the calendar's top strip): one-off
// notifications Windows shows at their time, even with the app closed (Core WindowsReminders).
// Windows' own schedule is the list - nothing stored here. Drawn on DialogShell in the window
// that holds the calendar. Esc closes the open form first, then the dialog; the backdrop closes.
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { HDate } from '@hebcal/core'
import { IconAdd20Regular, IconDelete20Regular, IconDismiss20Regular, IconSpeakerMute20Regular } from '@iconify-prerendered/vue-fluent'
import { serviceCall } from '@/webview-host/serviceClient'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { logged } from '@/utils/errorLog'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import DialogShell from '@/components/DialogShell.vue'
import DialogCard from '@/components/DialogCard.vue'
import AppSelect from '@/components/AppSelect.vue'
import SettingRow from '@/features/settings/SettingRow.vue'
import ToggleGroup from '@/features/settings/ToggleGroup.vue'

const props = defineProps<{ date: Date }>()
const emit = defineEmits<{ close: [] }>()

const hostWindow = useHostWindow()
/** The form's id: its Save button sits in the dialog's button row, outside the form. */
const formId = useId()
// DialogShell's own Escape is off: Escape closes the open form before the dialog.
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (event.code !== 'Escape') return
  event.preventDefault()
  if (editing.value !== null) editing.value = null
  else emit('close')
})
const dayLabel = computed(() => new HDate(props.date).renderGematriya())

interface Reminder { id: string; title: string; note: string; time: string; sound: string; style: string; snooze: boolean }

/** The Windows sounds offered (Core WindowsReminders.Sounds); the repeating ones only with the alarm style. */
const SOUNDS = ['none', 'default', 'reminder', 'sms', 'mail', 'im', 'alarm', 'alarm2', 'call'] as const
const REPEATING = new Set(['alarm', 'alarm2', 'call'])
const STYLES = ['brief', 'reminder', 'alarm'] as const
interface RemindersResult { reminders: Reminder[]; error?: string | null }

const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const reminders = shallowRef<Reminder[]>([])
/** The reminder being edited ('' = a new one); null = no form open. */
const editing = ref<string | null>(null)
const title = ref('')
const note = ref('')
const time = ref('20:00')
const sound = ref<string>('default')
const style = ref<string>('reminder')
const snooze = ref(false)
// A repeating sound needs the alarm style; leaving the alarm style drops it back to the default.
watch(style, (st) => { if (st !== 'alarm' && REPEATING.has(sound.value)) sound.value = 'default' })
let generation = 0

const styleOptions = computed(() => STYLES.map(st => ({ value: st as string, label: t(`hebrewCalendar.reminders.styles.${st}`) })))
// The repeating sounds are offered only with the alarm style.
const soundOptions = computed(() =>
  SOUNDS.filter(so => !REPEATING.has(so) || style.value === 'alarm').map(so => ({ value: so as string, label: t(`hebrewCalendar.reminders.sounds.${so}`) })),
)
const onOff = computed(() => [{ value: true, label: t('settings.yes') }, { value: false, label: t('settings.no') }])

async function load() {
  const mine = ++generation
  const day = isoDay(props.date)
  const r = await serviceCall<RemindersResult>('remindersList', { from: day, to: day }).catch(logged('DayRemindersDialog: load', null))
  if (mine !== generation) return
  reminders.value = r?.reminders ?? []
  // Nothing on this day yet: the form is open at once - adding is what the user came for.
  if (!reminders.value.length && editing.value === null) startNew()
}
watch(() => isoDay(props.date), () => { editing.value = null; void load() }, { immediate: true })

function startNew() {
  editing.value = ''
  title.value = ''
  note.value = ''
  time.value = '20:00'
  sound.value = 'default'
  style.value = 'reminder'
  snooze.value = false
}

function startEdit(r: Reminder) {
  editing.value = r.id
  title.value = r.title
  note.value = r.note
  time.value = r.time.slice(11, 16)
  style.value = r.style
  sound.value = r.sound
  snooze.value = r.snooze
}

function failed(error?: string | null) {
  showToast(t(error === 'past' ? 'hebrewCalendar.reminders.past' : 'hebrewCalendar.reminders.failed'), { variant: 'error' })
}

async function save() {
  const r = await serviceCall<RemindersResult>('reminderSave', {
    id: editing.value ?? '', title: title.value.trim(), note: note.value.trim(), time: `${isoDay(props.date)}T${time.value}`,
    sound: sound.value, style: style.value, snooze: snooze.value,
  }).catch(logged('DayRemindersDialog: save', null))
  if (!r || r.error) { failed(r?.error); return }
  editing.value = null
  void load()
}

async function remove(id: string) {
  const r = await serviceCall<RemindersResult>('reminderDelete', { value: id }).catch(logged('DayRemindersDialog: remove', null))
  if (!r || r.error) { failed(r?.error); return }
  if (editing.value === id) editing.value = null
  void load()
}
</script>

<template>
  <DialogShell width="420px" :close-on-escape="false" :aria-label="$t('hebrewCalendar.reminders.title')" @close="emit('close')">
    <template #title>
      <div class="rm-head">
        <span class="dlg-title rm-title">{{ $t('hebrewCalendar.reminders.title') }} · {{ dayLabel }}</span>
        <button class="rm-btn" type="button" :title="$t('hebrewCalendar.reminders.cancel')" @click="emit('close')"><IconDismiss20Regular /></button>
      </div>
    </template>
    <p class="dlg-text rm-hint">{{ $t('hebrewCalendar.reminders.hint') }}</p>
    <div v-if="reminders.length" class="rm-list">
      <div v-for="r in reminders" :key="r.id" class="rm-row">
        <button class="rm-item" type="button" :title="$t('hebrewCalendar.reminders.edit')" @click="startEdit(r)">
          <span class="rm-time">{{ r.time.slice(11, 16) }}</span>
          <span class="rm-text">{{ r.title }}</span>
          <IconSpeakerMute20Regular v-if="r.sound === 'none'" class="rm-muted" />
        </button>
        <button class="rm-btn" type="button" :title="$t('hebrewCalendar.reminders.delete')" @click="remove(r.id)"><IconDelete20Regular /></button>
      </div>
    </div>
    <form v-if="editing !== null" :id="formId" class="rm-form" @submit.prevent="save">
      <div class="rm-line">
        <input v-model="title" class="rm-input rm-grow" type="text" :placeholder="$t('hebrewCalendar.reminders.titlePlaceholder')" autofocus />
        <input v-model="time" class="rm-input rm-time-input" type="time" required />
      </div>
      <input v-model="note" class="rm-input" type="text" :placeholder="$t('hebrewCalendar.reminders.notePlaceholder')" />
      <DialogCard>
        <SettingRow :label="$t('hebrewCalendar.reminders.style')"><ToggleGroup v-model="style" :options="styleOptions" /></SettingRow>
        <SettingRow :label="$t('hebrewCalendar.reminders.sound')"><AppSelect v-model="sound" :options="soundOptions" /></SettingRow>
        <SettingRow :label="$t('hebrewCalendar.reminders.snooze')"><ToggleGroup v-model="snooze" :options="onOff" /></SettingRow>
      </DialogCard>
    </form>
    <template #actions>
      <div class="dlg-actions">
        <template v-if="editing !== null">
          <button class="dlg-btn" type="button" @click="editing = null">{{ $t('hebrewCalendar.reminders.cancel') }}</button>
          <button class="dlg-btn primary" type="submit" :form="formId">{{ $t('hebrewCalendar.reminders.save') }}</button>
        </template>
        <button v-else class="dlg-btn primary rm-add" type="button" @click="startNew">
          <IconAdd20Regular /><span>{{ $t('hebrewCalendar.reminders.add') }}</span>
        </button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.rm-head { display: flex; align-items: center; gap: 6px; }
.rm-title { flex: 1; min-width: 0; }
.rm-hint { color: var(--text-secondary); }
.rm-btn {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0;
  background: none; border: none; border-radius: 6px;
  color: var(--text-secondary); cursor: pointer;
}
.rm-btn:hover { color: var(--text-primary); background: color-mix(in srgb, var(--text-primary) 9%, transparent); }
/* The day's reminders as one settings-style card. */
.rm-list { display: flex; flex-direction: column; padding: 4px; border-radius: 12px; background: color-mix(in srgb, var(--text-primary) 6%, transparent); }
.rm-row { display: flex; align-items: center; gap: 2px; }
.rm-item {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px;
  padding: 6px 10px; background: none; border: none; border-radius: 8px;
  font-size: 13px; color: var(--text-primary); text-align: start; cursor: pointer;
}
.rm-item:hover { background: color-mix(in srgb, var(--text-primary) 6%, transparent); }
.rm-time { font-variant-numeric: tabular-nums; color: var(--text-secondary); }
.rm-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rm-muted { color: var(--text-secondary); }
.rm-form { display: flex; flex-direction: column; gap: 8px; }
.rm-line { display: flex; align-items: center; gap: 6px; }
.rm-grow { flex: 1 1 auto; min-width: 0; }
.rm-input {
  height: 30px; padding: 0 8px; font-size: 13px; box-sizing: border-box;
  background: var(--bg-primary); color: var(--text-primary);
  border: 1px solid var(--border-color); border-radius: 6px;
}
.rm-time-input { width: 96px; }
.rm-add { display: inline-flex; align-items: center; gap: 6px; }
</style>
