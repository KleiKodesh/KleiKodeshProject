<script setup lang="ts">
/**
 * One pill, in the app's single pill look (.app-pill in main.css: the address bar dropdown's
 * pills). Use it for every new pill; `chevron` for a pill that opens a menu.
 */
import { IconChevronDown12Regular } from '@iconify-prerendered/vue-fluent'

defineProps<{
  active?: boolean
  /** Tri-state middle: part of what it stands for is picked. */
  partial?: boolean
  /** A flat check mark before the text: ✓ when active, – when partial, empty otherwise. */
  check?: boolean
  /** Its menu is open. */
  open?: boolean
  /** It opens a menu: a small chevron after the text. */
  chevron?: boolean
  size?: 'small' | 'large'
  /** A resting fill, for pills on a page background rather than a panel. */
  filled?: boolean
}>()
</script>

<template>
  <button
    class="app-pill"
    :class="{ active, partial, open, 'app-pill--large': size === 'large', 'app-pill--filled': filled, 'app-pill--check': check }"
    @mousedown.prevent
  >
    <span v-if="check" class="app-pill__check" aria-hidden="true">{{ active ? '\u2713' : partial ? '\u2013' : '' }}</span>
    <span class="app-pill__text"><slot /></span>
    <IconChevronDown12Regular v-if="chevron" class="app-pill__chevron" />
  </button>
</template>

<style scoped>
.app-pill__text { overflow: hidden; text-overflow: ellipsis; }
/* Flat: a bare ✓ / – in the accent colour, like every other check mark; empty when off. */
.app-pill__check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 10px;
  font-size: 11px;
  line-height: 1;
  color: var(--accent-color);
}
.app-pill__chevron { flex-shrink: 0; width: 10px; height: 10px; opacity: 0.7; }
</style>
