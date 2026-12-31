<script setup lang="ts">
import { useDarkModeLook } from './darkModeLook'
import { useThemeStore } from './themeStore'

const store = useThemeStore()
const { icon, label } = useDarkModeLook()
</script>

<template>
  <button class="bar-btn" :title="`${label} (Ctrl+Shift+L)`" @click.stop="store.cycleDarkMode()">
    <component :is="icon" />
  </button>
</template>
