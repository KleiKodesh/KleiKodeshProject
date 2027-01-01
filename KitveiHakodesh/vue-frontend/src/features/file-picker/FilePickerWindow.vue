<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import DetachedWindow from '@/components/DetachedWindow.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { useTabStore } from '@/stores/tabStore'
import FilePicker from './FilePicker.vue'
import { openFileRequest, type OpenFileRequest } from './openFilePicker'

/** The open-file dialog in a window of its own, as the widgets' (DetachedWindow): the window's title bar, edges, size and place are the host's. */
const props = defineProps<{ request: OpenFileRequest }>()
const emit = defineEmits<{ close: [] }>()

/** The size the user chose for a start. */
const FIRST_SIZE = { width: 730, height: 420 }
const MIN_WIDTH = 480

/** The app stays in use beside the dialog: the split pane that asked may be closed by now. The file then opens in the window's own active tab. */
const shellPane = usePaneNavigation()
const tabStore = useTabStore()
const request = computed<OpenFileRequest>(() => {
  const asked = props.request
  return { ...asked, get pane() { return tabStore.tabs.some((tab) => tab.id === asked.pane.openTargetTabId) ? asked.pane : shellPane } }
})
// The app window that asked was closed, and this with it.
onBeforeUnmount(() => { if (openFileRequest.value === props.request) openFileRequest.value = null })

const { hostWindow } = props.request
const focusedBefore = hostWindow.document.activeElement as HTMLElement | null
/** Back to the window that asked, and to where the focus was in it. */
function close() {
  emit('close')
  hostWindow.focus()
  if (focusedBefore?.isConnected) focusedBefore.focus({ preventScroll: true })
}

// Asked for again while it is open: it comes to the front.
const detachedWindow = ref<InstanceType<typeof DetachedWindow> | null>(null)
watch(() => props.request, () => detachedWindow.value?.focus())

function onBlocked() {
  emit('close')
  showToast(t('filePicker.dialog.blocked'), { variant: 'error' })
}
</script>

<template>
  <DetachedWindow ref="detachedWindow" name="open-file" :title="$t('filePicker.dialog.title')" :width="FIRST_SIZE.width" :height="FIRST_SIZE.height" :min-width="MIN_WIDTH" @closed="emit('close')" @blocked="onBlocked">
    <FilePicker :request="request" @close="close" />
  </DetachedWindow>
</template>
