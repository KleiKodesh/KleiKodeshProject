<script setup lang="ts">
/**
 * Word's paste-options button after a paste (VS Code's PostEditWidget, dropOrPasteInto/browser/postEditWidget.ts): at the
 * pasted text's end, Ctrl or Ctrl+. opens it, K / M / T pick (useFastDocViewClipboard). Drawn in the window the editor is in
 * (useHostWindow, Teleport to its body); presses keep the focus in the text.
 */
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { IconClipboardPaste20Regular, IconClipboardTextLtr20Regular, IconTextEffects20Regular, IconTextT20Regular, IconChevronDown12Regular } from '@iconify-prerendered/vue-fluent'
import type { FastDocViewClipboard } from './useFastDocViewClipboard'
import type { FastDocViewPasteOption } from './fastDocViewPasteHtml'

const props = defineProps<{ clipboard: FastDocViewClipboard }>()
const hostWindow = useHostWindow()
const c = props.clipboard

const OPTIONS: { value: FastDocViewPasteOption; icon: object; label: string }[] = [
  { value: 'keepSource', icon: IconClipboardTextLtr20Regular, label: 'fastDocView.clipboard.keepSource' },
  { value: 'merge', icon: IconTextEffects20Regular, label: 'fastDocView.clipboard.merge' },
  { value: 'textOnly', icon: IconTextT20Regular, label: 'fastDocView.clipboard.textOnly' },
]
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div
      v-if="c.optionsShown.value && c.optionsAnchor.value"
      class="fast-doc-view-paste-options"
      data-test="paste-options"
      :style="{ left: `${c.optionsAnchor.value.x}px`, top: `${c.optionsAnchor.value.y + 4}px` }"
      @mousedown.prevent
    >
      <button
        class="paste-options-button"
        :title="c.withKeys($t('fastDocView.clipboard.pasteOptions'), 'doc.pasteOptions') + ' / Ctrl'"
        :aria-expanded="c.optionsMenuOpen.value"
        @click="c.optionsMenuOpen.value = !c.optionsMenuOpen.value"
      >
        <IconClipboardPaste20Regular />
        <span class="paste-options-ctrl">(Ctrl)</span>
        <IconChevronDown12Regular class="chevron" />
      </button>
      <div v-if="c.optionsMenuOpen.value" class="paste-options-menu" role="menu" :aria-label="$t('fastDocView.clipboard.pasteOptions')">
        <button
          v-for="option in OPTIONS"
          :key="option.value"
          role="menuitemradio"
          class="paste-option"
          :class="{ active: c.lastPaste.value?.option === option.value }"
          :aria-checked="c.lastPaste.value?.option === option.value"
          :data-option="option.value"
          :title="$t(option.label)"
          @click="c.changeOption(option.value)"
        >
          <component :is="option.icon" />
          <span>{{ $t(option.label) }}</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.fast-doc-view-paste-options {
  position: fixed;
  z-index: 1000;
  font-size: 12px;
  user-select: none;
}
.paste-options-button {
  display: flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 5px;
  border: 1px solid var(--border-color);
  border-radius: 3px;
  background: var(--bg-primary);
  color: var(--text-primary);
  box-shadow: 0 1px 3px color-mix(in srgb, var(--text-primary) 18%, transparent);
}
.paste-options-button svg { width: 16px; height: 16px; }
.paste-options-button .chevron { width: 9px; height: 9px; opacity: 0.75; }
.paste-options-ctrl { opacity: 0.75; }
.paste-options-menu {
  display: flex;
  flex-direction: column;
  margin-top: 2px;
  padding: 3px;
  min-width: 190px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  box-shadow: 0 4px 12px color-mix(in srgb, var(--text-primary) 20%, transparent);
}
.paste-option {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 8px;
  border-radius: 3px;
  color: var(--text-primary);
  text-align: start;
}
.paste-option svg { width: 18px; height: 18px; flex-shrink: 0; }
.paste-option:hover { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.paste-option.active { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent-color) 55%, transparent); }
</style>
