<script setup lang="ts">
/** A message above a search's results - the library search's and the folder search's alike. */
import MessageBanner from '@/components/MessageBanner.vue'

defineProps<{
  message: string
  severity?: 'info' | 'warning' | 'error'
  dismissible?: boolean
}>()
const emit = defineEmits<{ dismiss: [] }>()
</script>

<template>
  <MessageBanner
    class="search-banner"
    :message="message"
    :severity="severity"
    :dismissible="dismissible"
    @dismiss="emit('dismiss')"
  />
</template>

<style scoped>
.search-banner {
  flex: none;
  margin: 4px 8px;
}
</style>
