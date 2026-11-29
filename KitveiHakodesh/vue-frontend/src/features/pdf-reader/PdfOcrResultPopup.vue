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
          <span class="result-badge" :class="{ 'is-ocr': props.result.isOcr }">
            {{ resultLabel }}
          </span>
          <div v-if="props.isProcessing" class="processing-indicator">
            <IconHourglassOneQuarter20Regular class="spinner" />
            <span class="processing-text">{{ $t('pdfViewer.ocr.processing') }}</span>
          </div>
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
.popup-overlay {
  position: fixed;
  inset: 0;
  background: var(--backdrop-dialog);
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(2px);
  animation: fadeIn 150ms ease-out;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.popup {
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  width: min(600px, 92vw);
  box-shadow: 0 12px 48px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: slideUp 200ms cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translateY(20px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.popup-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-primary);
}

.header-left {
  flex: 1;
  display: flex;
  align-items: center;
}

.result-badge {
  font-size: 12px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--accent-color) 15%, transparent);
  color: var(--accent-color);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.result-badge.is-ocr {
  background: color-mix(in srgb, var(--status-warning) 15%, transparent);
  color: var(--status-warning);
}

.close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 4px;
  color: var(--text-secondary);
  background: none;
  border: none;
  cursor: pointer;
  transition: all 100ms ease;
}

.close-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
  color: var(--text-primary);
}

.close-btn svg {
  width: 16px;
  height: 16px;
}

.popup-content {
  flex: 1;
  min-height: 0;
  padding: 12px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.popup-textarea {
  flex: 1;
  width: 100%;
  padding: 10px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 14px;
  font-family: inherit;
  resize: none;
  direction: rtl;
  text-align: start;
  box-sizing: border-box;
  outline: none;
  transition: border-color 100ms ease;
  min-height: 180px;
  overflow: auto;
}

.popup-textarea:focus {
  border-color: var(--accent-color);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent-color) 20%, transparent);
}

.popup-textarea::placeholder {
  color: var(--text-secondary);
  opacity: 0.6;
}

.popup-footer {
  display: flex;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border-color);
  background: var(--bg-primary);
  justify-content: flex-end;
}

.action-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 16px;
  font-size: 13px;
  font-weight: 500;
  border-radius: 4px;
  border: none;
  cursor: pointer;
  transition: all 100ms ease;
}

.cancel-btn {
  border: 1px solid var(--border-color);
  background: var(--control-bg);
  color: var(--text-primary);
}

.cancel-btn:hover {
  background: var(--control-bg-hover);
}

.copy-btn {
  background: var(--accent-color);
  color: #fff;
  border: none;
}

.copy-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent-color) 82%, #000);
}

.copy-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.copy-btn.copied {
  background: var(--status-success);
  border: none;
  color: #fff;
  animation: pulse 300ms ease-out;
}

@keyframes pulse {
  0% { transform: scale(1); }
  50% { transform: scale(1.05); }
  100% { transform: scale(1); }
}

.footer-spacer {
  flex: 1;
}

.force-btn.active {
  border-color: var(--accent-color);
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 12%, var(--control-bg));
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
  gap: 6px;
  padding: 4px 10px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--status-warning) 15%, transparent);
  color: var(--status-warning);
  font-size: 12px;
  font-weight: 500;
}

.spinner {
  width: 14px;
  height: 14px;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.processing-text {
  letter-spacing: 0.5px;
}

.progress-container {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.progress-bar {
  flex: 1;
  height: 4px;
  background: color-mix(in srgb, var(--border-color) 50%, transparent);
  border-radius: 2px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent-color), var(--status-success));
  transition: width 150ms ease;
  border-radius: 2px;
  box-shadow: 0 0 8px rgba(0, 120, 212, 0.4);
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