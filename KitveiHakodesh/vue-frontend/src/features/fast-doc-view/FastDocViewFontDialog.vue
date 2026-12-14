<script setup lang="ts">
/**
 * Word's Font dialog (Home > Font launcher, Ctrl+D), its main fields: font, style (regular / italic / bold / bold italic),
 * size, font colour, underline style, and the effects strikethrough, superscript, subscript; a preview. Opens with what
 * the selection shows; OK sends only what was changed, as one format edit (one undo step). Drawn in the window it is
 * opened in (DialogShell teleports to the host window).
 */
import { computed, reactive } from 'vue'
import { useI18n } from 'vue-i18n'
import DialogShell from '@/components/DialogShell.vue'
import type { FastDocViewRunFormat, FastDocViewUnderlineStyle } from '@/webview-host/notebooksApi'
import type { RunLooks } from './useFastDocViewFormatting'
import { FONT_SIZES, TEXT_COLORS } from './fastDocViewFontChoices'

const props = defineProps<{ looks: RunLooks; bold: boolean; italic: boolean; underlineStyles: readonly FastDocViewUnderlineStyle[] }>()
const emit = defineEmits<{ apply: [value: FastDocViewRunFormat]; close: [] }>()
const { t } = useI18n()

type FontStyle = 'regular' | 'italic' | 'bold' | 'boldItalic'
const startStyle: FontStyle = props.bold ? (props.italic ? 'boldItalic' : 'bold') : props.italic ? 'italic' : 'regular'
const start = {
  font: props.looks.fontName ?? '',
  style: startStyle,
  size: props.looks.sizePt == null ? '' : String(props.looks.sizePt),
  color: props.looks.color && TEXT_COLORS.some(([hex]) => hex === props.looks.color) ? props.looks.color : '',
  underline: '' as FastDocViewUnderlineStyle | '',
  strike: props.looks.strike,
  superscript: props.looks.superscript,
  subscript: props.looks.subscript,
}
const form = reactive({ ...start })

function setScript(kind: 'superscript' | 'subscript', on: boolean) {
  form[kind] = on
  if (on) form[kind === 'superscript' ? 'subscript' : 'superscript'] = false
}

/** Only the fields changed from what the selection showed. */
const changes = computed<FastDocViewRunFormat>(() => {
  const value: FastDocViewRunFormat = {}
  if (form.font.trim() && form.font.trim() !== start.font) value.fontName = form.font.trim()
  if (form.style !== start.style) {
    value.bold = form.style === 'bold' || form.style === 'boldItalic'
    value.italic = form.style === 'italic' || form.style === 'boldItalic'
  }
  const points = Number(form.size)
  if (form.size !== start.size && Number.isFinite(points) && points >= 1 && points <= 1638) value.fontSizeHalfPoints = Math.round(points * 2)
  if (form.color !== start.color && form.color) value.color = form.color
  if (form.underline) value.underlineStyle = form.underline
  if (form.strike !== start.strike) value.strike = form.strike
  if (form.superscript !== start.superscript || form.subscript !== start.subscript)
    value.vertAlign = form.superscript ? 'superscript' : form.subscript ? 'subscript' : 'baseline'
  return value
})

const previewStyle = computed(() => ({
  fontFamily: form.font ? `"${form.font}"` : undefined,
  fontWeight: form.style === 'bold' || form.style === 'boldItalic' ? '700' : '400',
  fontStyle: form.style === 'italic' || form.style === 'boldItalic' ? 'italic' : 'normal',
  fontSize: Number(form.size) > 0 ? `${Math.min(Number(form.size), 48)}pt` : undefined,
  color: form.color ? `#${form.color}` : undefined,
  textDecorationLine: [form.underline && form.underline !== 'none' ? 'underline' : '', form.strike ? 'line-through' : ''].filter(Boolean).join(' ') || 'none',
  textDecorationStyle: form.underline === 'double' ? 'double' : form.underline === 'dotted' ? 'dotted' : form.underline === 'dash' ? 'dashed' : form.underline === 'wave' ? 'wavy' : 'solid',
  verticalAlign: form.superscript ? 'super' : form.subscript ? 'sub' : 'baseline',
}) as Record<string, string | undefined>)
</script>

<template>
  <DialogShell width="420px" :aria-label="t('fastDocView.font.dialog')" @close="emit('close')">
    <template #title><div class="dlg-title">{{ t('fastDocView.font.dialog') }}</div></template>
    <div class="font-dialog" data-test="font-dialog" dir="rtl">
      <label class="field wide">
        <span>{{ t('fastDocView.font.name') }}</span>
        <input v-model="form.font" data-test="font-dialog-name" />
      </label>
      <label class="field">
        <span>{{ t('fastDocView.font.style') }}</span>
        <select v-model="form.style" data-test="font-dialog-style">
          <option v-for="style in ['regular', 'italic', 'bold', 'boldItalic']" :key="style" :value="style">{{ t(`fastDocView.font.styles.${style}`) }}</option>
        </select>
      </label>
      <label class="field">
        <span>{{ t('fastDocView.formatBar.fontSize') }}</span>
        <input v-model="form.size" list="font-dialog-sizes" inputmode="decimal" data-test="font-dialog-size" />
        <datalist id="font-dialog-sizes"><option v-for="size in FONT_SIZES" :key="size" :value="size" /></datalist>
      </label>
      <label class="field">
        <span>{{ t('fastDocView.formatBar.textColor') }}</span>
        <select v-model="form.color" data-test="font-dialog-color">
          <option value="">{{ t('fastDocView.font.unchanged') }}</option>
          <option value="auto">{{ t('fastDocView.formatBar.automatic') }}</option>
          <option v-for="[hex, name] in TEXT_COLORS" :key="hex" :value="hex">{{ t(`fastDocView.formatBar.colors.${name}`) }}</option>
        </select>
      </label>
      <label class="field">
        <span>{{ t('fastDocView.font.underlineMenu') }}</span>
        <select v-model="form.underline" data-test="font-dialog-underline">
          <option value="">{{ t('fastDocView.font.unchanged') }}</option>
          <option value="none">{{ t('fastDocView.font.underlineStyles.none') }}</option>
          <option v-for="style in underlineStyles" :key="style" :value="style">{{ t(`fastDocView.font.underlineStyles.${style}`) }}</option>
        </select>
      </label>
      <fieldset class="effects wide">
        <legend>{{ t('fastDocView.font.effects') }}</legend>
        <label><input v-model="form.strike" type="checkbox" data-test="font-dialog-strike" /> {{ t('fastDocView.font.strike') }}</label>
        <label><input :checked="form.superscript" type="checkbox" data-test="font-dialog-superscript" @change="setScript('superscript', ($event.target as HTMLInputElement).checked)" /> {{ t('fastDocView.font.superscript') }}</label>
        <label><input :checked="form.subscript" type="checkbox" data-test="font-dialog-subscript" @change="setScript('subscript', ($event.target as HTMLInputElement).checked)" /> {{ t('fastDocView.font.subscript') }}</label>
      </fieldset>
      <div class="preview wide" :aria-label="t('fastDocView.font.preview')"><span :style="previewStyle">{{ form.font || t('fastDocView.font.previewText') }}</span></div>
    </div>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn primary" data-test="font-dialog-ok" @click="emit('apply', changes)">{{ t('fastDocView.font.ok') }}</button>
        <button class="dlg-btn" @click="emit('close')">{{ t('fastDocView.font.cancel') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.font-dialog {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 12px;
  font-size: 12px;
}
.wide { grid-column: 1 / -1; }
.field { display: flex; flex-direction: column; gap: 3px; }
.field input, .field select {
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
}
.effects { display: flex; gap: 14px; border: 1px solid var(--border-color); border-radius: 4px; padding: 4px 8px 6px; }
.effects label { display: flex; align-items: center; gap: 4px; }
.preview {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 56px;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
}
</style>
