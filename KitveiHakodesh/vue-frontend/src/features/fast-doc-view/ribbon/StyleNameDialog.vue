<script setup lang="ts">
/** A style's name: Word's "Create New Style from Formatting", or a new name for a style (`renaming`). A name a style of the gallery has is told here, before the edit. */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import DialogShell from '@/components/DialogShell.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

const props = defineProps<{ /** The gallery's names: the styles' own and the ones shown for them (not the renamed style's). */ taken: string[]; /** The name now of the style renamed. */ renaming?: string }>()
const emit = defineEmits<{ create: [name: string]; close: [] }>()

const hostWindow = useHostWindow()
const name = ref(props.renaming ?? '')
const field = ref<HTMLInputElement | null>(null)
const wanted = computed(() => name.value.trim().replace(/\s+/g, ' '))
const isTaken = computed(() => /^heading[1-6]$/i.test(wanted.value) || props.taken.some((other) => other.toLowerCase() === wanted.value.toLowerCase()))
// a comma parts a style's names in Word, and it takes none of the others
const isBad = computed(() => /[,;{}\\]/.test(wanted.value))
const ready = computed(() => !!wanted.value && !isTaken.value && !isBad.value && wanted.value !== props.renaming)

const focusedBefore = hostWindow.document.activeElement as HTMLElement | null
let created = false
onMounted(() => { field.value?.focus(); field.value?.select() })
// the editor puts the caret back itself once the style is made
onBeforeUnmount(() => { if (!created && focusedBefore?.isConnected) focusedBefore.focus({ preventScroll: true }) })

function create() {
  if (!ready.value) return
  created = true
  emit('create', wanted.value)
}
</script>

<template>
  <DialogShell width="300px" :aria-label="$t(renaming === undefined ? 'fastDocView.stylesGroup.create' : 'fastDocView.stylesGroup.rename')" @close="emit('close')">
    <template #title><p class="dlg-title">{{ $t(renaming === undefined ? 'fastDocView.stylesGroup.create' : 'fastDocView.stylesGroup.rename') }}</p></template>
    <input
      ref="field" v-model="name" class="style-name-field" maxlength="100" data-test="style-name"
      :placeholder="$t('fastDocView.stylesGroup.createName')" :aria-label="$t('fastDocView.stylesGroup.createName')" :aria-invalid="isTaken || isBad"
      @keydown.stop @keydown.enter.prevent="!$event.isComposing && create()"
    />
    <p v-if="isTaken || isBad" class="style-name-error" role="alert">{{ $t(isTaken ? 'fastDocView.stylesGroup.createTaken' : 'fastDocView.stylesGroup.createBad') }}</p>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('close')">{{ $t('components.cancel') }}</button>
        <button class="dlg-btn primary" :disabled="!ready" data-test="style-create" @click="create">{{ $t(renaming === undefined ? 'fastDocView.stylesGroup.createOk' : 'fastDocView.stylesGroup.renameOk') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.style-name-field {
  width: 100%;
  height: 30px;
  box-sizing: border-box;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 13px;
  outline: none;
}
.style-name-field:focus { border-color: var(--accent-color); }
.style-name-error { margin: 6px 0 0; font-size: 12px; color: var(--text-secondary); }
</style>
