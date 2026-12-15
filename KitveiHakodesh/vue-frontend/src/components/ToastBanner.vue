<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { useToast } from '@/composables/useToast'
import { IconDismiss16Regular } from '@iconify-prerendered/vue-fluent'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

// Global toast, Fluent 2 style: a compact card anchored to the bottom corner,
// NOT a full-width banner. Mount ONCE at the app root; trigger from anywhere
// with `import { showToast } from '@/composables/useToast'`.
// Also mounted in each detached window (DetachedWindow.vue): each copy shows the
// banner only when it was raised in its own window.
const { message, variant, progress, onClick, targetWindow, dismissToast } = useToast()
const hostWindow = useHostWindow()
const isHere = computed(() => targetWindow.value === hostWindow)

function onBannerClick() {
  const run = onClick.value
  dismissToast()
  run?.()
}

onBeforeUnmount(() => {
  if (isHere.value) dismissToast()
})
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <Transition name="toast-pop">
      <div
        v-if="message && isHere"
        class="toast"
        :class="`toast-${variant}`"
        role="status"
        @click="onBannerClick"
      >
        <span class="toast-icon" aria-hidden="true">
          <!-- success -->
          <svg v-if="variant === 'success'" viewBox="0 0 20 20" width="18" height="18" fill="currentColor">
            <path d="M10 2a8 8 0 1 1 0 16 8 8 0 0 1 0-16Zm3.6 5.4a.75.75 0 0 0-1.02-.05l-.05.05L9 10.94 7.47 9.4a.75.75 0 0 0-1.11 1l.05.06 2.06 2.06c.28.29.73.3 1.03.05l.05-.05 4.06-4.06a.75.75 0 0 0 0-1.06Z"/>
          </svg>
          <!-- error -->
          <svg v-else-if="variant === 'error'" viewBox="0 0 20 20" width="18" height="18" fill="currentColor">
            <path d="M10 2a8 8 0 1 1 0 16 8 8 0 0 1 0-16Zm2.3 5.7a.75.75 0 0 0-1.06 0L10 8.94 8.76 7.7a.75.75 0 1 0-1.06 1.06L8.94 10 7.7 11.24a.75.75 0 1 0 1.06 1.06L10 11.06l1.24 1.24a.75.75 0 0 0 1.06-1.06L11.06 10l1.24-1.24a.75.75 0 0 0 0-1.06Z"/>
          </svg>
          <!-- info -->
          <svg v-else viewBox="0 0 20 20" width="18" height="18" fill="currentColor">
            <path d="M10 2a8 8 0 1 1 0 16 8 8 0 0 1 0-16Zm0 7a.75.75 0 0 0-.74.65l-.01.1v3.5a.75.75 0 0 0 1.49.1l.01-.1V9.75A.75.75 0 0 0 10 9Zm0-3a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/>
          </svg>
        </span>
        <span class="toast-text">
          {{ message }}
          <span v-if="progress !== null" class="toast-progress">
            <span
              class="toast-progress-track"
              role="progressbar"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="progress"
            >
              <span class="toast-progress-fill" :style="{ width: `${progress}%` }" />
            </span>
            <span class="toast-progress-percent">{{ progress }}%</span>
          </span>
        </span>
        <button v-if="onClick" class="toast-close" :title="$t('components.close')" @click.stop="dismissToast()">
          <IconDismiss16Regular />
        </button>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.toast {
  position: fixed;
  bottom: 20px;
  /* Logical inline-end: right in LTR, left in this RTL app — matches Windows'
     mirrored toast corner. */
  inset-inline-end: 20px;
  z-index: 10001;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(360px, calc(100vw - 40px));
  padding: 12px 14px;
  font-family: var(--header-font);
  font-size: 13px;
  line-height: 1.4;
  color: var(--text-primary);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.14), 0 0 2px rgba(0, 0, 0, 0.12);
  cursor: pointer;
}

.toast-icon {
  flex-shrink: 0;
  display: inline-flex;
  color: var(--accent-color);
}
.toast-success .toast-icon {
  color: var(--status-success);
}
.toast-error .toast-icon {
  color: var(--status-danger);
}

.toast-text {
  flex: 1;
  min-width: 0;
}

.toast-progress {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.toast-progress-track {
  flex: 1;
  min-width: 180px;
  height: 4px;
  overflow: hidden;
  background: var(--border-color);
  border-radius: 2px;
}
.toast-progress-fill {
  display: block;
  height: 100%;
  background: var(--accent-color);
  border-radius: 2px;
  transition: width 300ms ease;
}
.toast-progress-percent {
  min-width: 4ch;
  font-variant-numeric: tabular-nums;
}
.toast-close {
  flex-shrink: 0;
  display: inline-flex;
  padding: 2px;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
}

/* Fluent-ish entrance: slide up + fade, unhurried. */
.toast-pop-enter-active {
  transition: transform 320ms cubic-bezier(0.1, 0.9, 0.2, 1), opacity 320ms ease;
}
.toast-pop-leave-active {
  transition: transform 250ms ease, opacity 250ms ease;
}
.toast-pop-enter-from,
.toast-pop-leave-to {
  transform: translateY(16px);
  opacity: 0;
}
</style>
