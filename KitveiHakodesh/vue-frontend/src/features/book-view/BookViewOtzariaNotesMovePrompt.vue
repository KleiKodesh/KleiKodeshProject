<script setup lang="ts">
/**
 * Asked once, when the library is Otzaria's and its notes file is shared (issue #412), while
 * notes of its books are still only ours: move them into Otzaria's file, so they show in both
 * apps. "Not now" asks again next start; "Delete" deletes them here.
 */
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { showToast } from '@/composables/useToast'
import { discardNotesNotInOtzaria, getOtzariaNotesState, moveNotesToOtzaria } from '@/webview-host/userSettingsDb'

/** Set by the former "Don't ask again" button; still honored for users who clicked it. */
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

async function discard() {
  notesToMove.value = 0
  try {
    await discardNotesNotInOtzaria()
  } catch (error) {
    showToast(t('bookView.otzariaNotesDiscardFailed'))
    console.error('discardNotesNotInOtzaria', error)
  }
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
    :extra-label="t('bookView.otzariaNotesDiscard')"
    :cancel-label="t('bookView.otzariaNotesMoveLater')"
    @confirm="move"
    @extra="discard"
    @cancel="notesToMove = 0"
  />
</template>
