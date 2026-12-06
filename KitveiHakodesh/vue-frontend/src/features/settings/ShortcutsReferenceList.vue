<template>
  <div class="shortcuts-list">
    <!-- Settings only: search (by action or by keys, like VS Code's keyboard shortcuts editor)
         and reset all. -->
    <div v-if="editable" class="shortcuts-toolbar">
      <input
        v-model="query"
        type="search"
        class="shortcuts-search"
        :placeholder="$t('settings.shortcutsEdit.searchPlaceholder')"
        :aria-label="$t('settings.shortcutsEdit.searchPlaceholder')"
      />
      <button type="button" class="toolbar-button" :disabled="!shortcuts.hasOverrides" @click="confirmingResetAll = true">
        <IconArrowUndo16Regular />
        <span>{{ $t('settings.shortcutsEdit.resetAll') }}</span>
      </button>
    </div>

    <p v-if="groups.length === 0" class="no-results">{{ $t('settings.shortcutsEdit.noResults') }}</p>

    <template v-for="group in groups" :key="group.id">
      <div class="shortcuts-group-label">{{ $t(group.label) }}</div>
      <div class="shortcuts-card">
        <div v-for="def in group.rows" :key="def.id" class="shortcut-row" :class="{ editing: editingId === def.id }">
          <span class="shortcut-description">
            {{ $t(def.label) }}
            <span v-if="editable && shortcuts.isOverridden(def.id)" class="modified-badge">{{ $t('settings.shortcutsEdit.modified') }}</span>
          </span>

          <!-- Recording: the keys field itself becomes the input (Chrome's extension shortcuts). -->
          <div v-if="editingId === def.id" class="key-field recording" data-search-ignore>
            <template v-if="draft">
              <template v-for="(key, ki) in comboKeys(draft, arrows)" :key="ki">
                <span v-if="ki > 0" class="kbd-plus">+</span>
                <kbd>{{ key }}</kbd>
              </template>
            </template>
            <span v-else class="capture-prompt">{{ $t('settings.shortcutsEdit.pressKeys') }}</span>
          </div>

          <!-- Changeable: the keys are a button - click to change (VS Code). Built in: plain, with a lock. -->
          <component
            :is="editable && !def.fixed ? 'button' : 'div'"
            v-else
            :type="editable && !def.fixed ? 'button' : undefined"
            class="key-field"
            :class="{ clickable: editable && !def.fixed, fixed: editable && def.fixed }"
            :title="editable ? (def.fixed ? $t('settings.shortcutsEdit.fixed') : $t('settings.shortcutsEdit.edit')) : undefined"
            @click="editable && !def.fixed && startEdit(def.id)"
          >
            <span v-if="shortcuts.combosFor(def.id).length === 0" class="no-keys">{{ $t('settings.shortcutsEdit.none') }}</span>
            <template v-for="(combo, ci) in shortcuts.combosFor(def.id)" :key="combo">
              <span v-if="ci > 0" class="kbd-plus">/</span>
              <template v-for="(key, ki) in comboKeys(combo, arrows)" :key="ki">
                <span v-if="ki > 0" class="kbd-plus">+</span>
                <kbd>{{ key }}</kbd>
              </template>
            </template>
            <IconEdit16Regular v-if="editable && !def.fixed" class="field-icon edit-icon" />
            <IconLockClosed16Regular v-else-if="editable" class="field-icon" />
          </component>

          <!-- Only a changed row has an action: no empty slot, so the keys reach the card's edge. -->
          <div v-if="editable && !def.fixed && shortcuts.isOverridden(def.id) && editingId !== def.id" class="shortcut-actions">
            <button
              type="button"
              class="row-action"
              :title="$t('settings.shortcutsEdit.restore')"
              :aria-label="$t('settings.shortcutsEdit.restore')"
              @click="restore(def.id)"
            ><IconArrowUndo16Regular /></button>
          </div>

          <!-- While recording: what the keys would do, and Save / Remove / Cancel. -->
          <div v-if="editingId === def.id" class="shortcut-editor" data-search-ignore>
            <span v-if="draftProblem" class="error">{{ draftProblem }}</span>
            <span v-else-if="draftConflicts.length > 0" class="warning">{{ conflictText }}</span>
            <span v-else class="hint">{{ $t('settings.shortcutsEdit.captureHint') }}</span>
            <span class="editor-buttons">
              <button type="button" class="msg-button primary" :disabled="!canSave" @click="save">{{ $t('settings.shortcutsEdit.save') }}</button>
              <button type="button" class="msg-button" @click="removeKeys">{{ $t('settings.shortcutsEdit.remove') }}</button>
              <button type="button" class="msg-button" @click="stopEdit">{{ $t('settings.shortcutsEdit.cancel') }}</button>
            </span>
          </div>
          <div v-else-if="notice?.id === def.id" class="shortcut-editor" data-search-ignore>
            <span class="hint">{{ notice.text }}</span>
          </div>
        </div>
      </div>
    </template>
  </div>

  <ConfirmDialog
    v-if="confirmingResetAll"
    :title="$t('settings.shortcutsEdit.resetAll')"
    :desc="$t('settings.shortcutsEdit.resetAllConfirm')"
    @confirm="resetAll"
    @cancel="confirmingResetAll = false"
  />
</template>

<script setup lang="ts">
/**
 * Every keyboard shortcut, drawn from `@/shortcuts/shortcutRegistry` (so the list and the
 * behaviour cannot drift). With `editable` (Settings) it works like the shortcut editors people
 * know (VS Code, Chrome's extension shortcuts, Word's Customize Keyboard):
 *  - a search box filters by action name or by keys ("ctrl+j");
 *  - click a row's keys: the field turns into the recorder; press the keys, see at once what
 *    they are used for now ("Currently assigned to..."), then Enter or Save. Esc or Cancel
 *    leaves the row as it was; Remove leaves it without keys;
 *  - a changed row says so ("Changed") and has an undo arrow; Reset all sits by the search;
 *  - built-in rows show their keys with a lock and do nothing on click.
 * Without it (the setup wizard) the list is for reading only.
 *
 * Recording: the shortcuts store's `capturing` makes every shortcut handler stand aside, and
 * this listener takes the keydown (stopPropagation: handlers after it never see it). Keyup and
 * the next letters typed reach the page as usual.
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { useEventListener, useWindowSize } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { IconEdit16Regular, IconArrowUndo16Regular, IconLockClosed16Regular } from '@iconify-prerendered/vue-fluent'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { ACTIVE_SHORTCUTS, SHORTCUT_GROUPS, SHORTCUTS_BY_ID } from '@/shortcuts/shortcutRegistry'
import { comboFromEvent, comboKeys, comboProblem, comboText, type Combo } from '@/shortcuts/shortcutCombo'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'

withDefaults(defineProps<{ editable?: boolean }>(), { editable: false })

const { t } = useI18n()
const shortcuts = useShortcutsStore()
const hostWindow = useHostWindow()

const arrows = computed(() => ({
  left: t('settings.shortcutsList.leftArrow'),
  right: t('settings.shortcutsList.rightArrow'),
  up: t('settings.shortcutsList.upArrow'),
  down: t('settings.shortcutsList.downArrow'),
}))
const keysText = (combo: Combo) => comboText(combo, arrows.value)

// The side commentary columns need a wide enough pane (BookViewPage's 650px isWideScreen gate):
// below it both keys do nothing, so the rows are not listed. Measured on the window.
const SIDE_COMMENTARY_MIN_WIDTH = 650
const SIDE_COMMENTARY_IDS = new Set(['book.commentaryRight', 'book.commentaryLeft'])
const { width: windowWidth } = useWindowSize({ window: hostWindow })

// ── Search: by the action's text or by its keys ("ctrl+j", "f8") ──────────────────────────
const query = ref('')
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '')
function matchesQuery(id: string, label: string): boolean {
  const q = squash(query.value)
  if (!q) return true
  if (squash(label).includes(q)) return true
  return shortcuts.combosFor(id).some((c) => squash(keysText(c)).includes(q))
}

const groups = computed(() => {
  const narrow = windowWidth.value < SIDE_COMMENTARY_MIN_WIDTH
  return SHORTCUT_GROUPS
    .map((g) => ({
      ...g,
      rows: ACTIVE_SHORTCUTS.filter((d) =>
        d.group === g.id && !(narrow && SIDE_COMMENTARY_IDS.has(d.id)) && matchesQuery(d.id, t(d.label))),
    }))
    .filter((g) => g.rows.length > 0)
})

// ── Recording ────────────────────────────────────────────────────────────────────────────
const editingId = ref<string | null>(null)
/** The keys pressed so far in the recorder (not saved until Enter / Save). */
const draft = ref<Combo | null>(null)
/** One line under a row after an action (a restore that could not take back every key). */
const notice = ref<{ id: string; text: string } | null>(null)

function startEdit(id: string): void {
  editingId.value = id
  draft.value = null
  notice.value = null
  shortcuts.capturing = true
}

function stopEdit(): void {
  editingId.value = null
  draft.value = null
  shortcuts.capturing = false
}

onBeforeUnmount(() => { if (editingId.value) stopEdit() })
// Focus left the window (Alt+Tab, another app window): no press can arrive, stop waiting.
useEventListener(hostWindow, 'blur', () => { if (editingId.value) stopEdit() })

const draftProblem = computed(() => {
  const id = editingId.value
  const combo = draft.value
  if (!id || !combo) return ''
  // A row's own default is always allowed back (Ctrl+Alt+J is AltGr, but it is the default).
  const problem = SHORTCUTS_BY_ID.get(id)!.defaults.includes(combo) ? null : comboProblem(combo)
  if (problem) return t(`settings.shortcutsEdit.problem.${problem}`)
  const fixed = shortcuts.conflictsFor(id, combo).find((c) => c.def.fixed)
  if (fixed) return t('settings.shortcutsEdit.conflictFixed', { keys: keysText(combo), name: t(fixed.def.label) })
  return ''
})

const draftConflicts = computed(() =>
  editingId.value && draft.value ? shortcuts.conflictsFor(editingId.value, draft.value) : [])

const conflictText = computed(() => t('settings.shortcutsEdit.conflict', {
  keys: draft.value ? keysText(draft.value) : '',
  name: draftConflicts.value.map((c) => t(c.def.label)).join('", "'),
}))

const canSave = computed(() => draft.value != null && !draftProblem.value)

function save(): void {
  if (!editingId.value || !draft.value || !canSave.value) return
  shortcuts.assign(editingId.value, draft.value)
  stopEdit()
}

function removeKeys(): void {
  if (editingId.value) shortcuts.clear(editingId.value)
  stopEdit()
}

useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (!editingId.value) return
  const bare = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey
  // Tab / Shift+Tab move on to the buttons, as everywhere (never a shortcut on their own).
  if (e.code === 'Tab' && !e.ctrlKey && !e.altKey) { e.stopPropagation(); return }
  e.preventDefault()
  e.stopPropagation()
  if (e.repeat) return
  if (bare && e.code === 'Escape') { stopEdit(); return }
  // Enter confirms (VS Code). A bare Enter can never be a shortcut, so nothing is lost.
  if (bare && (e.code === 'Enter' || e.code === 'NumpadEnter')) { save(); return }
  const combo = comboFromEvent(e)
  if (combo) draft.value = combo // a lone modifier: the combination is still being built
}, { capture: true })

function restore(id: string): void {
  const taken = shortcuts.reset(id)
  notice.value = taken.length > 0
    ? { id, text: taken.map((c) => t('settings.shortcutsEdit.resetTaken', { keys: keysText(c.combo), name: t(c.def.label) })).join(' ') }
    : null
}

const confirmingResetAll = ref(false)
function resetAll(): void {
  confirmingResetAll.value = false
  stopEdit()
  notice.value = null
  shortcuts.resetAll()
}
</script>

<style scoped>
.shortcuts-list {
  display: flex;
  flex-direction: column;
}

.shortcuts-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.shortcuts-search {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  font-size: 13px;
  color: var(--text-primary);
  background: var(--settings-card-fill, transparent);
  border: 1px solid color-mix(in srgb, var(--text-primary) 12%, transparent);
  border-radius: 6px;
  outline: none;
}
.shortcuts-search:focus {
  border-color: var(--accent-color);
}
.toolbar-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  font-size: 13px;
  color: var(--text-primary);
  background: var(--settings-card-fill, transparent);
  border: 1px solid color-mix(in srgb, var(--text-primary) 12%, transparent);
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.toolbar-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}
.toolbar-button:disabled {
  opacity: 0.5;
  cursor: default;
}

.no-results {
  font-size: 13px;
  color: var(--text-secondary);
  padding: 12px 4px;
}

.shortcuts-group-label {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  padding: 16px 4px 8px;
}

/* A soft card, like every other settings group. */
.shortcuts-card {
  background: var(--settings-card-fill, transparent);
  border-radius: 12px;
  overflow: hidden;
  padding: 4px 0;
}

.shortcut-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-height: 44px;
  padding-block: 4px;
  padding-inline: var(--settings-row-inset, 24px) 6px;
}
.shortcut-row.editing {
  background: color-mix(in srgb, var(--accent-color) 6%, transparent);
}

.shortcut-description {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
  text-align: start;
}
.modified-badge {
  margin-inline-start: 6px;
  padding: 1px 6px;
  font-size: 11px;
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 12%, transparent);
  border-radius: 8px;
}

/* The keys. As a button it reads like a field: a frame on hover, the pencil appears. */
.key-field {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  min-height: 30px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
}
.key-field.clickable {
  cursor: pointer;
}
.key-field.clickable:hover,
.key-field.clickable:focus-visible {
  border-color: color-mix(in srgb, var(--text-primary) 18%, transparent);
  background: color-mix(in srgb, var(--text-primary) 4%, transparent);
  outline: none;
}
.key-field.recording {
  min-width: 160px;
  justify-content: center;
  border-color: var(--accent-color);
  box-shadow: 0 0 0 1px var(--accent-color);
  background: transparent;
}
.key-field.fixed kbd {
  opacity: 0.7;
}
.field-icon {
  width: 14px;
  height: 14px;
  margin-inline-start: 4px;
  color: var(--text-secondary);
  opacity: 0.6;
}
/* Always there, greyed; full strength on hover / focus. */
.key-field.clickable:hover .edit-icon,
.key-field.clickable:focus-visible .edit-icon {
  opacity: 1;
  color: var(--text-primary);
}

.shortcut-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.row-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.row-action:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
  color: var(--text-primary);
}

.capture-prompt {
  font-size: 12px;
  color: var(--accent-color);
}
.no-keys {
  font-size: 12px;
  color: var(--text-secondary);
}

.shortcut-editor {
  flex-basis: 100%;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 2px 0 8px;
  font-size: 12px;
}
.shortcut-editor .hint {
  color: var(--text-secondary);
}
.shortcut-editor .error {
  color: var(--status-danger);
}
.shortcut-editor .warning {
  color: var(--status-warning, var(--text-primary));
}
.editor-buttons {
  display: inline-flex;
  gap: 6px;
  margin-inline-start: auto;
}

.msg-button {
  height: 26px;
  padding: 0 12px;
  font-size: 12px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 15%, transparent);
  border-radius: 4px;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
}
.msg-button.primary {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: #fff;
}
.msg-button:disabled {
  opacity: 0.5;
  cursor: default;
}

kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 22px;
  padding: 0 6px;
  font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
  border: none;
  border-radius: 6px;
  white-space: nowrap;
  direction: ltr;
}

.kbd-plus {
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1;
}
</style>
