<script setup lang="ts">
/**
 * Asked once, when the library is Otzaria's and its notes file is shared (issue #412), while
 * notes of its books are still only ours: move them into Otzaria's file, so they show in both
 * apps. "Not now" asks again next start; "Don't ask again" never asks (the notes stay ours,
 * still shown here).
 */
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { showToast } from '@/composables/useToast'
import { getOtzariaNotesState, moveNotesToOtzaria } from '@/webview-host/userSettingsDb'

/** Disk name, namespaced by area (see settingsStore KEYS). */
const DECLINED_KEY = 'notes.otzariaMoveDeclined'
/** Asked at most once per app run, whatever the windows and books opened. */
let askedThisRun = false

const { t } = useI18n()
const notesToMove = ref(0)

onMounted(async () => {
  if (askedThisRun || localStorage.getItem(DECLINED_KEY) === 'true') return
  askedThisRun = true
  try {
    const state = await getOtzariaNotesState()
    if (state.shared && state.notesToMove > 0) notesToMove.value = state.notesToMove
  } catch (error) {
    console.error('getOtzariaNotesState', error)
  }
})

async function move() {
  notesToMove.value = 0
  try {
    const moved = await moveNotesToOtzaria()
    showToast(t('bookView.otzariaNotesMoved', { count: moved }))
  } catch (error) {
    showToast(t('bookView.otzariaNotesMoveFailed'))
    console.error('moveNotesToOtzaria', error)
  }
}

function neverAsk() {
  localStorage.setItem(DECLINED_KEY, 'true')
  notesToMove.value = 0
}
</script>

<template>
  <ConfirmDialog
    v-if="notesToMove > 0"
    safe
    enter-action="cancel"
    :title="t('bookView.otzariaNotesMoveTitle')"
    :desc="t('bookView.otzariaNotesMoveDesc', { count: notesToMove })"
    :confirm-label="t('bookView.otzariaNotesMoveConfirm')"
    :extra-label="t('bookView.otzariaNotesMoveNever')"
    :cancel-label="t('bookView.otzariaNotesMoveLater')"
    @confirm="move"
    @extra="neverAsk"
    @cancel="notesToMove = 0"
  />
</template>
