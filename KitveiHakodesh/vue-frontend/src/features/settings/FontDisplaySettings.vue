<script setup lang="ts">
import { ref } from 'vue'

defineOptions({ inheritAttrs: false })
import FontSelectorCmp from './FontSelector.vue'
import SliderSetting from './SliderSetting.vue'
import SettingRow from './SettingRow.vue'
import ToggleGroup from './ToggleGroup.vue'

import { useI18n } from 'vue-i18n'
import { useSettingsCardStyle } from './settingsCardStyle'

const { t } = useI18n()

/** Every label names its target (book body or commentaries) so the two panes are never confused. */
// On the settings page each category has its own page, so the target is already named
// by the page heading: the suffix only adds noise there.
const cardStyle = useSettingsCardStyle()
function withTarget(label: string): string {
  if (cardStyle) return label
  return `${label} - ${t(props.forCommentary ? 'settings.font.forCommentary' : 'settings.font.forBook')}`
}

const props = defineProps<{
  headerFont: string
  textFont: string
  fontSize: number
  /** Optional: a caller that does not offer the weight slider yet renders at 400. */
  fontWeight?: number
  linePadding: number
  /**
   * Exact line spacing. This setting is global (one attribute on <html>) while this
   * component renders once per pane, so only the book instance shows the control —
   * gated on the explicit flag below rather than on `fixedLineHeight === undefined`,
   * because Vue casts an absent Boolean prop to `false`, never `undefined`.
   */
  fixedLineHeight?: boolean
  showFixedLineHeight?: boolean
  /**
   * Body font for books that carry cantillation marks. Only the book instance offers
   * it (the commentary instance leaves both undefined) — teamim appear in the book
   * text, not in the commentaries.
   */
  teamimTextFont?: string
  showTeamimFont?: boolean
  /** Default family per picker, badged in its list. Bare family names. */
  defaultHeaderFont?: string
  defaultTextFont?: string
  defaultTeamimFont?: string
  /** Commentary instance: labels end with "commentaries" instead of "book body". */
  forCommentary?: boolean
}>()

/**
 * Names for the weights the slider stops on — the number alone reads as arbitrary.
 * Falls back to the bare number for a step this map does not cover.
 *
 * The range stops at 700: Heebo is variable and keeps thickening
 * past it, but Taamey Frank CLM ships as two STATIC faces (regular + bold), so a
 * te'amim book only ever renders two of these steps — 300-500 all look regular and
 * 600-700 both look bold. Offering 800/900 would add steps nothing distinguishes.
 */
const WEIGHT_STEPS = new Set([300, 400, 500, 600, 700])

function formatWeight(value: number): string {
  const name = WEIGHT_STEPS.has(value) ? t(`settings.font.weight${value}`) : ''
  return name ? `${name} (${value})` : String(value)
}

const emit = defineEmits<{
  'update:headerFont': [string]
  'update:textFont': [string]
  'update:teamimTextFont': [string]
  'update:fontSize': [number]
  'update:fontWeight': [number]
  'update:linePadding': [number]
  'update:fixedLineHeight': [boolean]
  closeOther: []
}>()

const headerFontRef = ref<InstanceType<typeof FontSelectorCmp> | null>(null)
const textFontRef = ref<InstanceType<typeof FontSelectorCmp> | null>(null)
const teamimFontRef = ref<InstanceType<typeof FontSelectorCmp> | null>(null)

function closeDropdowns(except?: 'header' | 'text' | 'teamim') {
  if (except !== 'header' && headerFontRef.value) headerFontRef.value.isOpen = false
  if (except !== 'text' && textFontRef.value) textFontRef.value.isOpen = false
  if (except !== 'teamim' && teamimFontRef.value) teamimFontRef.value.isOpen = false
}

defineExpose({ closeDropdowns })

function onHeaderToggle() {
  closeDropdowns('header')
  emit('closeOther')
}

function onTextToggle() {
  closeDropdowns('text')
  emit('closeOther')
}

function onTeamimToggle() {
  closeDropdowns('teamim')
  emit('closeOther')
}
</script>

<template>
  <div v-bind="$attrs" :class="{ 'font-display-flat': cardStyle }">
    <div v-if="cardStyle" class="settings-group-title">{{ $t('settings.group.fonts') }}</div>
    <FontSelectorCmp
      ref="headerFontRef"
      :label="withTarget($t('settings.font.header'))"
      :model-value="headerFont"
      font-type="sans-serif"
      :default-font="defaultHeaderFont"
      @update:model-value="emit('update:headerFont', $event)"
      @toggle="onHeaderToggle"
    />
    <FontSelectorCmp
      ref="textFontRef"
      :label="withTarget($t('settings.font.text'))"
      :model-value="textFont"
      font-type="serif"
      :default-font="defaultTextFont"
      @update:model-value="emit('update:textFont', $event)"
      @toggle="onTextToggle"
    />
    <FontSelectorCmp
      v-if="showTeamimFont"
      ref="teamimFontRef"
      :label="withTarget($t('settings.font.taamim'))"
      :hint="$t('settings.font.taamimHint')"
      :model-value="teamimTextFont ?? ''"
      font-type="serif"
      :default-font="defaultTeamimFont"
      @update:model-value="emit('update:teamimTextFont', $event)"
      @toggle="onTeamimToggle"
    />
    <div v-if="cardStyle" class="settings-group-title">{{ $t('settings.group.layout') }}</div>
    <SliderSetting
      :label="withTarget($t('settings.font.size'))"
      :model-value="fontSize"
      :min="50"
      :max="200"
      :step="5"
      suffix="%"
      @update:model-value="emit('update:fontSize', $event)"
    />
    <SliderSetting
      :label="withTarget($t('settings.font.weight'))"
      :hint="$t('settings.font.weightHint')"
      :model-value="fontWeight ?? 400"
      :min="300"
      :max="700"
      :step="100"
      :format-value="formatWeight"
      @update:model-value="emit('update:fontWeight', $event)"
    />
    <!-- e.g. the text column width: shown before the line spacing -->
    <slot name="before-line-height" />
    <SliderSetting
      :label="withTarget($t('settings.font.lineHeight'))"
      :model-value="linePadding"
      :min="1.2"
      :max="3.0"
      :step="0.1"
      @update:model-value="emit('update:linePadding', $event)"
    />
    <SettingRow
      v-if="showFixedLineHeight"
      :label="withTarget($t('settings.font.lineMode'))"
      :hint="$t('settings.font.lineModeHint')"
    >
      <ToggleGroup
        :model-value="fixedLineHeight"
        :options="[
          { label: $t('settings.font.lineModeNormal'), value: false },
          { label: $t('settings.font.lineModeExact'), value: true },
        ]"
        @update:model-value="emit('update:fixedLineHeight', $event)"
      />
    </SettingRow>
  </div>
</template>
