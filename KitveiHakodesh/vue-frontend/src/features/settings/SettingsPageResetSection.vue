<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { ref, computed, reactive } from 'vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SettingsIndexResetRow from './SettingsIndexResetRow.vue'
import SettingsFolderIndexResetRows from './SettingsFolderIndexResetRows.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { useSettings } from './useSettingsPage'
import { resetting, resetEverything } from './appResetState'
import { showToast } from '@/composables/useToast'
import { useI18n } from 'vue-i18n'
import { IconChevronLeft20Regular } from '@iconify-prerendered/vue-fluent'
import type { AppResetChoices } from '@/webview-host/bridge'

const { resetSettings, resetSearchIndex, resetCatalogTocIndex, resetDocumentLocatorIndex } = useSettings()

type ConfirmAction = {
  label: string
  desc: string
  action: () => Promise<void> | void
  successMessage?: string
  /** The app reset: the dialog also shows the "also delete" boxes. */
  withResetChoices?: boolean
}
/** The reset-all action's name. Single source for the button, the confirm dialog and the
 *  progress overlay — they named the same action in three separate literals before. */
const { t } = useI18n()
const RESET_ALL_LABEL = computed(() => t('settings.reset.all'))

const pendingConfirm = ref<ConfirmAction | null>(null)

function confirmAction(action: ConfirmAction) {
  pendingConfirm.value = action
}

async function runConfirmed() {
  if (!pendingConfirm.value) return
  const action = pendingConfirm.value
  pendingConfirm.value = null
  await action.action()
  if (action.successMessage) showToast(action.successMessage, { variant: 'success' })
}

function cancelConfirm() {
  pendingConfirm.value = null
}

async function resetSettingsAndReload() {
  resetting.value = true
  await resetSettings()
  window.location.reload()
}

function confirmResetSettings() {
  confirmAction({
    label: t('settings.reset.settings'),
    desc: t('settings.reset.settingsConfirm'),
    action: resetSettingsAndReload,
  })
}

// What the app reset does only when ticked. Unticked every time the dialog opens.
const resetChoices = reactive<AppResetChoices>({
  deleteNotes: false,
  removeLibraries: false,
  deleteIndexes: false,
  defaultIndexFolder: false,
})

function confirmResetAll() {
  resetChoices.deleteNotes = false
  resetChoices.removeLibraries = false
  resetChoices.deleteIndexes = false
  resetChoices.defaultIndexFolder = false
  confirmAction({
    label: RESET_ALL_LABEL.value,
    desc: t('settings.reset.allConfirm'),
    // resetEverything sets the `resetting` flag itself before it starts.
    action: () => resetEverything({ ...resetChoices }),
    withResetChoices: true,
  })
}
// The window this is drawn in: its menus and dialogs open there (hostWindow.ts).
const hostWindow = useHostWindow()
</script>

<template>
  <div data-section="section-reset" :data-section-label="$t('settings.reset.section')">
    <div id="section-reset" class="section-label">{{ $t('settings.reset.section') }}</div>

    <!-- Edge-style: each reset is a whole clickable row that opens its confirm dialog. -->
    <div class="reset-list">
      <button type="button" class="reset-row" @click="confirmResetSettings">
        <span class="reset-row-text">
          <span class="reset-row-title">{{ $t('settings.reset.settings') }}</span>
          <span class="reset-row-desc" data-search-ignore>{{ $t('settings.reset.settingsDesc') }}</span>
        </span>
        <IconChevronLeft20Regular class="reset-row-chevron" />
      </button>
      <!-- The one destructive-to-everything action, in red. -->
      <button type="button" class="reset-row danger" @click="confirmResetAll">
        <span class="reset-row-text">
          <span class="reset-row-title">{{ RESET_ALL_LABEL }}</span>
          <span class="reset-row-desc" data-search-ignore>{{ $t('settings.reset.allDesc') }}</span>
        </span>
        <IconChevronLeft20Regular class="reset-row-chevron" />
      </button>
    </div>
    <!-- The index rebuilds, each also offered in its own section (search index, library,
         local files): the same row component, so both places behave alike. Their own card,
         under their own group title. -->
    <div class="settings-group-title">{{ $t('settings.group.indexes') }}</div>
    <div class="reset-index-list">
      <SettingsIndexResetRow
        :label="$t('composables.index.rebuildFullTextSearch')"
        :desc="$t('settings.reset.searchIndexDesc')"
        :confirm-desc="$t('settings.reset.searchIndexConfirm')"
        :success-message="$t('settings.reset.searchIndexDone')"
        :action="resetSearchIndex"
      />
      <SettingsIndexResetRow
        :label="$t('composables.index.rebuildCatalogToc')"
        :desc="$t('settings.reset.catalogDesc')"
        :confirm-desc="$t('settings.reset.catalogConfirm')"
        :success-message="$t('settings.reset.catalogDone')"
        :action="resetCatalogTocIndex"
      />
      <SettingsIndexResetRow
        :label="$t('composables.index.rebuildLocalFiles')"
        :desc="$t('settings.reset.filesDesc')"
        :confirm-desc="$t('settings.reset.filesConfirm')"
        :success-message="$t('settings.reset.filesDone')"
        :action="resetDocumentLocatorIndex"
      />
      <SettingsFolderIndexResetRows />
    </div>
  </div>

  <ConfirmDialog
    v-if="pendingConfirm"
    :title="pendingConfirm.label"
    :desc="pendingConfirm.desc"
    :enter-action="pendingConfirm.withResetChoices ? 'cancel' : undefined"
    @confirm="runConfirmed"
    @cancel="cancelConfirm"
  >
    <div v-if="pendingConfirm.withResetChoices" class="reset-choices">
      <label><input v-model="resetChoices.deleteNotes" type="checkbox" /> {{ $t('settings.reset.alsoNotes') }}</label>
      <label><input v-model="resetChoices.removeLibraries" type="checkbox" /> {{ $t('settings.reset.alsoLibraries') }}</label>
      <label><input v-model="resetChoices.deleteIndexes" type="checkbox" /> {{ $t('settings.reset.alsoIndexes') }}</label>
      <label><input v-model="resetChoices.defaultIndexFolder" type="checkbox" /> {{ $t('settings.reset.alsoIndexFolder') }}</label>
    </div>
  </ConfirmDialog>

  <!--
    A reset can take many seconds: wiping the FTS index has to wait for an in-flight
    index build to drain its flush+merge pipeline before the directory is safe to
    delete. Without this the confirm dialog just closed and the app sat there looking
    dead, so the reset read as broken and users clicked away or killed the app mid-wipe.
    Teleported to <body> because this section is inside a scrolling settings pane that
    would otherwise clip the overlay and confine it to a fraction of the screen.
  -->
  <Teleport :to="hostWindow.document.body">
    <div v-if="resetting" class="reset-overlay app-overlay-area">
      <LoadingAnimation :text="RESET_ALL_LABEL" />
    </div>
  </Teleport>
</template>

<style scoped>
/* The resets list is a soft card like every other settings group: the card fill, 12px
   corners. The index list needs no fill of its own: its rows are setting rows, which already
   carry the card fill and round the card's corners (a second fill here doubled it). */
.reset-list {
  margin-bottom: 12px;
  background: var(--settings-card-fill);
  border-radius: 12px;
  overflow: hidden;
}
.reset-row {
  display: flex;
  align-items: center;
  gap: 16px;
  width: 100%;
  min-height: 60px;
  padding: 10px 24px;
  box-sizing: border-box;
  text-align: start;
  background: transparent;
  border: none;
  border-radius: 0;
  cursor: pointer;
  color: var(--text-primary);
  transition: background-color 100ms ease;
}
.reset-row:hover {
  background: color-mix(in srgb, var(--text-primary) 4%, transparent);
}
.reset-row:active {
  background: color-mix(in srgb, var(--text-primary) 2%, transparent);
}
.reset-row:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}
.reset-row-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.reset-row-title {
  font-size: 14px;
  line-height: 20px;
}
.reset-row-desc {
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.reset-row-chevron {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  color: var(--text-secondary);
}
.reset-row-chevron:dir(ltr) {
  scale: -1 1;
}
.reset-row.danger .reset-row-title {
  color: var(--status-danger);
  font-weight: 600;
}
.reset-row.danger:hover {
  background: color-mix(in srgb, var(--status-danger) 6%, transparent);
}
</style>

<!-- Unscoped on purpose: the overlay is Teleported to <body>, so it is outside this
     component's subtree and a scoped rule's data attribute would never match it. -->
<style>
/* Inside ConfirmDialog's card (its slot), which is Teleported too. */
.reset-choices {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--text-primary);
}

.reset-choices label {
  display: flex;
  align-items: center;
  gap: 6px;
}

.reset-overlay {
  /* Above every other overlay in the app (the highest is the toast banner at 10001):
     this one exists to be the last thing on screen before the reload. */
  z-index: 10002;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-primary);
  /* The opaque full-viewport box is what actually swallows clicks aimed at the half-wiped
     UI behind it; the cursor just says why nothing is responding. */
  cursor: progress;
}
</style>
