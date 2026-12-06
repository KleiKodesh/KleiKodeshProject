<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { ref, computed } from 'vue'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { IconChevronDown20Regular, IconChevronUp20Regular } from '@iconify-prerendered/vue-fluent'
import { detectAvailableFonts, BUNDLED_FONTS } from '@/webview-host/fontsApi'
import HintIcon from '@/components/HintIcon.vue'
import SettingRow from './SettingRow.vue'
import { useSettingsCardStyle } from './settingsCardStyle'

const hostWindow = useHostWindow()
// Settings page: an Edge-style card row (SettingRow) with the picker at the end.
// Setup wizard / book view: label above the picker, as before.
const cardStyle = useSettingsCardStyle()

const props = defineProps<{
  label: string
  modelValue: string
  fontType: 'sans-serif' | 'serif'
  hint?: string
  /**
   * Family this picker's setting falls back to, badged in the list. One per dropdown:
   * the book text and the te'amim text have different defaults, and the header picker
   * has none worth badging. Bare family name, no fallback chain.
   */
  defaultFont?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [string]; toggle: [] }>()

const boxRef = ref<HTMLElement | null>(null)
const dropdownRef = ref<HTMLElement | null>(null)
const isOpen = ref(false)
const dropdownStyle = ref<Record<string, string>>({})

// On first open the cache miss triggers a fetch; subsequent opens resolve instantly.
// Bundled fonts are shown immediately so the list is never empty while loading.
// isLoading only shows if the full list hasn't landed yet (first open only).
const availableFonts = ref<string[]>([...BUNDLED_FONTS])
const isLoading = ref(false)
let loadGeneration = 0

useDropdownClose(
  dropdownRef,
  () => {
    isOpen.value = false
  },
  { ignore: [boxRef] },
)

function toggle() {
  if (isOpen.value) {
    isOpen.value = false
    return
  }
  // Position BEFORE opening so the dropdown mounts already fixed under the box. Opening
  // first mounted it unpositioned at the bottom of <body> for a tick; the viewport fitter
  // could measure it there and pin a translate that pushed it off-screen, so it opened
  // for some clicks and not others. Max height goes through a CSS variable because the
  // fitter owns (and clears) the inline max-height.
  if (boxRef.value) {
    const rect = boxRef.value.getBoundingClientRect()
    const spaceBelow = hostWindow.innerHeight - rect.bottom - 8
    const spaceAbove = rect.top - 8
    const goUp = spaceAbove > spaceBelow
    const maxH = Math.min(200, goUp ? spaceAbove : spaceBelow)
    dropdownStyle.value = {
      position: 'fixed',
      left: rect.left + 'px',
      width: rect.width + 'px',
      zIndex: '10000',
      '--font-dropdown-max-height': maxH + 'px',
      ...(goUp
        ? { bottom: hostWindow.innerHeight - rect.top + 4 + 'px', top: 'auto' }
        : { top: rect.bottom + 4 + 'px', bottom: 'auto' }),
    }
  }
  isOpen.value = true
  emit('toggle')
  void loadFonts()
}

async function loadFonts() {
  const generation = ++loadGeneration
  // Only show the spinner if the cache isn't warm yet (promise not yet resolved).
  // Either way, don't clear the list — bundled fonts stay visible throughout.
  isLoading.value = true
  try {
    const fonts = await detectAvailableFonts()
    if (generation === loadGeneration) availableFonts.value = fonts
  } finally {
    if (generation === loadGeneration) isLoading.value = false
  }
}

function select(font: string) {
  emit('update:modelValue', `'${font}', ${props.fontType}`)
  isOpen.value = false
}

const displayName = computed(() => props.modelValue.match(/'([^']+)'/)?.[1] ?? props.modelValue)

defineExpose({ isOpen })
</script>

<template>
  <component
    :is="cardStyle ? SettingRow : 'div'"
    v-bind="cardStyle ? { label, hint } : { class: 'setting-row setting-row-item' }"
  >
    <label v-if="!cardStyle" class="setting-label">{{ label }}<HintIcon v-if="hint" :hint="hint" /></label>
    <div ref="boxRef" class="select-box" :class="{ card: cardStyle }" :data-label="label" @click="toggle" tabindex="0">
      <span class="select-display">{{ displayName }}</span>
      <span class="select-preview" :style="{ fontFamily: modelValue }">אבג דהו</span>
      <component
        :is="isOpen ? IconChevronUp20Regular : IconChevronDown20Regular"
        class="select-chevron"
      />
    </div>
    <Teleport :to="hostWindow.document.body">
      <div
        v-if="isOpen"
        ref="dropdownRef"
        class="select-dropdown"
        :style="dropdownStyle"
        @click.stop
      >
        <div v-if="isLoading" class="select-loading">…</div>
        <div
          v-for="font in availableFonts"
          :key="font"
          class="select-option"
          :class="{ selected: modelValue.includes(font) }"
          @click="select(font)"
        >
          <span class="opt-name">{{ font }}</span>
          <span v-if="font === defaultFont" class="opt-badge">{{ $t('settings.font.default') }}</span>
          <span class="opt-preview" :style="{ fontFamily: `'${font}'` }">אבג דהו</span>
        </div>
      </div>
    </Teleport>
  </component>
</template>

<style scoped>
.setting-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
}
/* Zero-specificity default so the row is self-sufficient outside the settings
   page (setup wizard); SettingsPage.vue's [data-section] rule overrides it. */
:where(.setting-label) {
  font-size: 11px;
  color: var(--text-secondary);
}
.setting-label {
  display: flex;
  align-items: center;
  gap: 4px;
}

.select-box {
  display: flex;
  align-items: center;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
  border: 1px solid transparent;
  border-radius: 8px;
}
.select-box:hover {
  background: color-mix(in srgb, var(--text-primary) 14%, transparent);
}

.select-display {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.select-preview {
  font-size: 13px;
  color: var(--text-primary);
  padding-inline-end: 6px;
  flex-shrink: 0;
}
.select-chevron {
  color: var(--text-secondary);
  flex-shrink: 0;
}
/* Settings page dropdown: 30px raised chip, 6px corners. */
.select-box.card {
  width: 260px;
  max-width: 100%;
  height: 30px;
  padding-inline: 10px 8px;
  gap: 8px;
  /* the full-text search options chip look: soft grey fill, no border */
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
  border: 1px solid transparent;
  border-radius: 8px;
}
.select-box.card:hover {
  background: color-mix(in srgb, var(--text-primary) 14%, transparent);
}
.select-box.card:focus-visible {
  outline: none;
  border-color: var(--accent-color);
}
.select-box.card .select-display {
  font-size: 13px;
  color: var(--text-primary);
}
.select-box.card .select-preview {
  font-size: 13px;
  color: var(--text-secondary);
}
.select-box.card .select-chevron {
  width: 16px;
  height: 16px;
}
</style>

<style>
.select-dropdown {
  max-height: var(--font-dropdown-max-height, 200px);
  overflow-y: auto;
  background: var(--bg-secondary);
  border: none;
  border-radius: 10px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
  padding: 4px;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}
.select-loading {
  padding: 0 10px;
  height: 32px;
  line-height: 32px;
  text-align: center;
  color: var(--text-secondary);
}
.select-option {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 10px;
  height: 32px;
  cursor: pointer;
  color: var(--text-primary);
  gap: 8px;
  border-radius: 6px;
}
.opt-name {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
/* Marks the one family this picker defaults to — see the defaultFont prop. Pushed up
   against the name (the preview keeps the far edge via the row's space-between). */
.opt-badge {
  flex-shrink: 0;
  margin-inline-end: auto;
  font-size: 12px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--text-primary) 12%, transparent);
  color: var(--text-primary);
}
.opt-preview {
  font-size: 13px;
}
.select-option:hover {
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
}
/* chosen row: solid accent, white text (the full-text search options look) */
.select-option.selected {
  background: var(--accent-color);
  color: #fff;
}
.select-option.selected .opt-name,
.select-option.selected .opt-badge {
  color: #fff;
}
.select-option.selected .opt-badge {
  background: rgba(255, 255, 255, 0.25);
}
</style>
