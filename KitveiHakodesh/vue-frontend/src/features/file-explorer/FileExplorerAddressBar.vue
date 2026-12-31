<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import {
  IconArrowRight20Regular, IconArrowLeft20Regular, IconArrowUp20Regular, IconArrowClockwise20Regular,
  IconChevronDown12Regular, IconChevronLeft16Regular, IconDesktop20Regular,
} from '@iconify-prerendered/vue-fluent'
import { QUICK_ACCESS } from './explorerPaths'
import { explorerKey } from './explorerKeys'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { t } from '@/i18n'

/** Windows' top row: back, forward, the places been in, up, and the address: steps to press, or a field to type a path in, with refresh at its end. */
const props = defineProps<{
  path: string
  crumbs: { name: string; path: string }[]
  canBack: boolean
  canForward: boolean
  canUp: boolean
  /** The folders been in, and which of them is open. */
  history: string[]
  at: number
  /** The dialog's frame: the menu keeps inside it. */
  within?: HTMLElement | null
}>()
const emit = defineEmits<{ back: []; forward: []; up: []; goTo: [number]; refresh: []; open: [string]; done: [] }>()

const editing = ref(false)
const typed = ref('')
const field = ref<HTMLInputElement | null>(null)

function edit() {
  typed.value = props.path === QUICK_ACCESS ? '' : props.path
  editing.value = true
  void nextTick(() => field.value?.select())
}
function leave() {
  if (!editing.value) return
  editing.value = false
  emit('done')
}
function go() {
  const target = typed.value
  leave()
  if (target.trim()) emit('open', target)
}
defineExpose({ edit })

const nameOf = (path: string) => (path === QUICK_ACCESS ? t('fileExplorer.quickAccess') : path ? path.replace(/\\$/, '').split('\\').pop()! : t('fileExplorer.thisPc'))
const menu = ref<InstanceType<typeof ContextMenu> | null>(null)
const places = computed<ContextMenuItem[]>(() => props.history.map((path, index) => ({ type: 'checkbox' as const, label: `\u2068${nameOf(path)}\u2069`, title: path, checked: index === props.at, onChange: () => { menu.value?.hide(); emit('goTo', index) } })).reverse())
function showPlaces(event: MouseEvent) {
  const button = (event.currentTarget as HTMLElement).getBoundingClientRect()
  void menu.value?.showAtPosition(button.left, button.bottom + 2, button.right)
}
</script>

<template>
  <div class="address-row">
    <button class="nav-btn" :disabled="!canBack" :title="$t('fileExplorer.back')" @click="emit('back')"><IconArrowRight20Regular class="dir-icon" /></button>
    <button class="nav-btn" :disabled="!canForward" :title="$t('fileExplorer.forward')" @click="emit('forward')"><IconArrowLeft20Regular class="dir-icon" /></button>
    <button class="nav-btn places" :disabled="history.length < 2" :title="$t('fileExplorer.dialog.recentPlaces')" @click="showPlaces"><IconChevronDown12Regular /></button>
    <button class="nav-btn" :disabled="!canUp" :title="$t('fileExplorer.up')" @click="emit('up')"><IconArrowUp20Regular /></button>

    <div class="address" :class="{ editing }" @click.self="edit">
      <input
        v-if="editing"
        ref="field"
        v-model="typed"
        class="address-field"
        dir="ltr"
        spellcheck="false"
        autocomplete="off"
        :aria-label="$t('fileExplorer.address')"
        @keydown.enter.prevent.stop="go"
        @keydown.esc.prevent.stop="leave"
        @keydown="explorerKey($event) || $event.stopPropagation()"
        @blur="leave"
      />
      <template v-else>
        <button class="crumb pc" :title="$t('fileExplorer.thisPc')" @click="emit('open', '')">
          <IconDesktop20Regular /><span v-if="!crumbs.length">{{ $t('fileExplorer.thisPc') }}</span>
        </button>
        <div class="crumbs" @click.self="edit">
          <template v-for="crumb in crumbs" :key="crumb.path">
            <IconChevronLeft16Regular class="separator dir-icon" />
            <button class="crumb" :title="crumb.path" @click="emit('open', crumb.path)"><bdi>{{ crumb.name }}</bdi></button>
          </template>
        </div>
        <button class="in-address" :title="$t('fileExplorer.refresh')" @click="emit('refresh')"><IconArrowClockwise20Regular /></button>
      </template>
    </div>
    <ContextMenu :within="within" ref="menu" :items="places" />
  </div>
</template>

<style scoped>
.address-row {
  display: flex;
  align-items: center;
  gap: 2px;
  box-sizing: content-box;
  height: var(--toolbar-horizontal-height);
  padding: var(--toolbar-horizontal-padding);
  flex-shrink: 0;
  background: var(--bg-toolbar);
}
.nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  flex-shrink: 0;
  border-radius: 4px;
  color: var(--text-primary);
}
.nav-btn:hover:not(:disabled) {
  background: var(--hover-bg);
}
.nav-btn:disabled {
  opacity: 0.35;
}
.address {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 24px;
  box-sizing: border-box;
  border: 1px solid var(--border-color);
  margin-inline-start: 6px;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--input-bg);
  cursor: text;
}
.address.editing {
  background: var(--input-bg-focus);
  box-shadow: inset 0 -2px 0 var(--item-selected-border);
}
.nav-btn.places {
  width: 18px;
}
.in-address {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 4px;
  color: var(--text-secondary);
}
.in-address svg {
  width: 16px;
  height: 16px;
}
.in-address:hover {
  background: var(--hover-bg);
}
.address-field {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 6px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
}
.crumbs {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: hidden;
}
.crumb {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 20px;
  padding: 0 4px;
  border-radius: 4px;
  font-size: 12px;
  white-space: nowrap;
  color: var(--text-primary);
}
.crumb bdi {
  overflow: hidden;
  text-overflow: ellipsis;
}
.crumb.pc,
.crumb:last-child {
  flex-shrink: 0;
  max-width: 100%;
}
.crumb:hover {
  background: var(--hover-bg);
}
.separator {
  flex-shrink: 0;
  color: var(--text-secondary);
}
</style>
