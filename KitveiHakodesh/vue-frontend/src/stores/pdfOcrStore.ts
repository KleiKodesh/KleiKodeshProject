import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { OcrScript } from '@/features/pdf-reader/pdfOcrTypes'

export const usePdfOcrStore = defineStore('pdfOcr', () => {
  const isActive = ref(false)
  const script = ref<OcrScript>('mixed')
  // Force (OCR the image even where the PDF has a text layer): on by default.
  const skipExistingText = ref(true)
  // View: show only the text layer (the page images hidden, the text in colour), in a font of the
  // reader's choice ('' = the font the PDF's text layer uses). Applies while the OCR window is open.
  const textOnly = ref(false)
  const textFont = ref('')

  function toggle() {
    isActive.value = !isActive.value
  }

  function deactivate() {
    isActive.value = false
  }

  function setScript(value: OcrScript) {
    script.value = value
  }

  function toggleTextOnly() {
    textOnly.value = !textOnly.value
  }
  function setTextFont(value: string) {
    textFont.value = value
  }

  function toggleSkipExistingText() {
    skipExistingText.value = !skipExistingText.value
  }

  return { isActive, script, skipExistingText, textOnly, textFont, toggle, deactivate, setScript, toggleSkipExistingText, toggleTextOnly, setTextFont }
})
