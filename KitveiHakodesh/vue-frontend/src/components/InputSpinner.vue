<script setup lang="ts">
// Small spinning ring for inside a search field while a search runs.
// Fades in after a short delay, so a fast search never flashes it.
</script>

<template>
  <span class="input-spinner" aria-hidden="true" />
</template>

<style scoped>
.input-spinner {
  flex: none;
  width: 14px;
  height: 14px;
  margin-inline: 6px;
  border: 2px solid var(--accent-color);
  border-top-color: transparent;
  border-radius: 50%;
  opacity: 0;
  animation:
    input-spinner-show 0s linear 250ms forwards,
    input-spinner-spin 0.8s linear infinite;
}

@keyframes input-spinner-show {
  to {
    opacity: 1;
  }
}

@keyframes input-spinner-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
