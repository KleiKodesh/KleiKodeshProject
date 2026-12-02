<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
import { ref, computed, watch } from 'vue'
import { IconDismiss20Regular, IconCopy20Regular, IconCheckmark20Regular, IconHourglassOneQuarter20Regular, IconAdd20Regular, IconScanText20Regular } from '@iconify-prerendered/vue-fluent'
import type { OcrSelectionResult, OcrScript } from './pdfOcrTypes'

const hostWindow = useHostWindow()

const props = defineProps<{
  result: OcrSelectionResult
  script: OcrScript
  isProcessing?: boolean
  processingProgress?: number
}>()
const emit = defineEmits<{ dismiss: []; 'update:script': [OcrScript]; startNew: []; rerun: [force: boolean] }>()

const textRef = ref<HTMLTextAreaElement | null>(null)
const copied = ref(false)
const editableText = ref(props.result.text ?? '')

// Keep editableText in sync if the result changes (e.g. OCR finishes)
watch(() => props.result.text, (val) => {
  editableText.value = val ?? ''
})

const resultLabel = computed(() => {
  return props.result.isOcr ? t('pdfViewer.ocr.recognizedText') : t('pdfViewer.ocr.selectedText')
})

// The chrome stays RTL, but the recognised text itself follows the script that
// produced it — Latin output in an RTL box moves its trailing punctuation to the
// wrong end, and the box is editable, so the user reads and types into it.
const textDirection = computed(() => (props.script === 'english' ? 'ltr' : 'rtl'))

const copyButtonLabel = computed(() => {
  return copied.value ? t('pdfViewer.ocr.copied') : t('pdfViewer.ocr.copy')
})

async function copyText() {
  const text = editableText.value
  let success = false

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      success = true
    } catch {
      // Clipboard API blocked (e.g. WebView2 focus on iframe) — fall through to execCommand
    }
  }

  if (!success && textRef.value) {
    textRef.value.focus()
    textRef.value.select()
    success = hostWindow.document.execCommand('copy')
  }

  if (success) {
    copied.value = true
    setTimeout(() => { copied.value = false }, 1200)
  }
}

const SCRIPTS = computed<{ value: OcrScript; label: string }[]>(() => [
  { value: 'hebrew', label: t('pdfViewer.ocr.scriptHebrew') },
  { value: 'rashi', label: t('pdfViewer.ocr.scriptRashi') },
  { value: 'mixed', label: t('pdfViewer.ocr.scriptMixed') },
  { value: 'english', label: 'English' },
])
/** Another script: the same area is recognised again in it (a text layer's own text has no script). */
function pickScript(value: OcrScript) {
  if (value === props.script) return
  emit('update:script', value)
  emit('rerun', true)
}

function onOverlayClick(event: MouseEvent) {
  if (event.target === event.currentTarget) emit('dismiss')
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('dismiss')
}
</script>

<template>
  <div class="popup-overlay" @click="onOverlayClick" @keydown="onKeydown">
    <div class="popup" dir="rtl">
      <div class="popup-header">
        <div class="header-left">
          <IconScanText20Regular class="win-icon" />
          <span class="result-badge" :class="{ 'is-ocr': props.result.isOcr }">
            {{ resultLabel }}
          </span>
          <div v-if="props.isProcessing" class="processing-indicator">
            <IconHourglassOneQuarter20Regular class="spinner" />
            <span class="processing-text">{{ $t('pdfViewer.ocr.processing') }}</span>
          </div>
        </div>
        <!-- The language (script) the area was / is read in: another one reads the same area again. -->
        <div class="segmented" role="radiogroup">
          <button
            v-for="s in SCRIPTS"
            :key="s.value"
            role="radio"
            :aria-checked="props.script === s.value"
            :class="{ active: props.script === s.value }"
            :disabled="props.isProcessing"
            @click="pickScript(s.value)"
          >
            {{ s.label }}
          </button>
        </div>
        <button class="close-btn" @click="emit('dismiss')" :title="$t('pdfViewer.closeEsc')" :disabled="props.isProcessing">
          <IconDismiss20Regular />
        </button>
      </div>

      <div class="popup-content">
        <textarea
          ref="textRef"
          class="popup-textarea"
          v-model="editableText"
          :placeholder="editableText ? '' : $t('pdfViewer.ocr.noText')"
          spellcheck="true"
          :dir="textDirection"
          :disabled="props.isProcessing"
        />
        <div v-if="props.isProcessing" class="progress-container">
          <div class="progress-bar">
            <div class="progress-fill" :style="{ width: ((props.processingProgress ?? 0) * 100) + '%' }" />
          </div>
          <span class="progress-text">{{ Math.round((props.processingProgress ?? 0) * 100) }}%</span>
        </div>
      </div>

      <div class="popup-footer">
        <button
          class="action-btn cancel-btn force-btn"
          :class="{ active: props.result.forced }"
          :aria-pressed="!!props.result.forced"
          :disabled="props.isProcessing"
          :title="$t('pdfReader.ocrResult.forceTitle')"
          @click="emit('rerun', !props.result.forced)"
        >
          <IconScanText20Regular class="icon" />
          <span>{{ $t('pdfReader.ocrResult.force') }}</span>
        </button>
        <button
          class="action-btn cancel-btn"
          :disabled="props.isProcessing"
          :title="$t('pdfReader.ocrResult.startNewTitle')"
          @click="emit('startNew')"
        >
          <IconAdd20Regular class="icon" />
          <span>{{ $t('pdfReader.ocrResult.startNew') }}</span>
        </button>
        <span class="footer-spacer" />
        <button class="action-btn cancel-btn" @click="emit('dismiss')" :disabled="props.isProcessing">{{ $t('pdfViewer.cancel') }}</button>
        <button 
          class="action-btn copy-btn" 
          :disabled="!editableText || props.isProcessing" 
          :class="{ copied: copied }"
          @click="copyText"
          :title="$t('pdfViewer.ocr.copyForCut')"
        >
          <IconCheckmark20Regular v-if="copied" class="icon" />
          <IconCopy20Regular v-else class="icon" />
          <span>{{ copyButtonLabel }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The OCR window's look (PdfReaderOcrBar.vue): small title strip, compact body, flat small buttons. */
.popup-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.25);
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
}

.popup {
  background: var(--bg-toolbar);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  width: min(420px, 92vw);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.2);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.popup-header {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 2px 0 8px;
  border-bottom: 1px solid var(--border-color);
  background: color-mix(in srgb, var(--text-primary) 4%, transparent);
}

.header-left {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.win-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--accent-color);
}

.result-badge {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.segmented {
  display: flex;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  overflow: hidden;
}
.segmented button {
  height: 20px;
  padding: 0 7px;
  font-size: 11px;
  color: var(--text-secondary);
  background: none;
  border: none;
  border-inline-start: 1px solid var(--border-color);
  cursor: pointer;
  white-space: nowrap;
}
.segmented button:first-child {
  border-inline-start: none;
}
.segmented button:hover:not(:disabled) {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
}
.segmented button.active {
  color: var(--accent-color);
  font-weight: 600;
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}
.segmented button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 4px;
  color: var(--text-secondary);
  background: none;
  border: none;
  cursor: pointer;
}

.close-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
  color: var(--text-primary);
}

.close-btn svg {
  width: 14px;
  height: 14px;
}

.popup-content {
  flex: 1;
  min-height: 0;
  padding: 8px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.popup-textarea {
  flex: 1;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 13px;
  font-family: inherit;
  resize: none;
  direction: rtl;
  text-align: start;
  box-sizing: border-box;
  outline: none;
  min-height: 120px;
  overflow: auto;
}

.popup-textarea:focus {
  border-color: var(--accent-color);
}

.popup-textarea::placeholder {
  color: var(--text-secondary);
  opacity: 0.6;
}

.popup-footer {
  display: flex;
  gap: 5px;
  padding: 0 8px 8px;
  justify-content: flex-end;
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 10px;
  font-size: 11px;
  font-weight: 500;
  border-radius: 5px;
  border: none;
  cursor: pointer;
  white-space: nowrap;
}

.cancel-btn {
  border: 1px solid var(--border-color);
  background: none;
  color: var(--text-primary);
}

.cancel-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}

.copy-btn {
  background: var(--accent-color);
  color: #fff;
  border: 1px solid var(--accent-color);
}

.copy-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent-color) 88%, #000);
}

.copy-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.copy-btn.copied {
  background: var(--status-success);
  border-color: var(--status-success);
  color: #fff;
}

.footer-spacer {
  flex: 1;
}

.force-btn.active {
  border-color: var(--accent-color);
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}

.action-btn .icon,
.copy-btn .icon {
  width: 14px;
  height: 14px;
  color: inherit;
}

.processing-indicator {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--status-warning);
}

.spinner {
  width: 13px;
  height: 13px;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.progress-container {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.progress-bar {
  flex: 1;
  height: 3px;
  background: color-mix(in srgb, var(--border-color) 50%, transparent);
  border-radius: 2px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: var(--accent-color);
  transition: width 150ms ease;
  border-radius: 2px;
}

.progress-text {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  min-width: 28px;
  text-align: start;
}

.close-btn:disabled,
.action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
