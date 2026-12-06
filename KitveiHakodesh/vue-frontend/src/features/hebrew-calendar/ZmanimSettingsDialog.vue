<script setup lang="ts">
// Zmanim settings dialog: the place (country, city, neighbourhood), the community custom
// and which zman lines to show. Drawn on DialogShell, in the window that hosts the tool (the
// widget window or the calendar page: useHostWindow); Esc or the backdrop closes.
import { IconDismiss20Regular } from '@iconify-prerendered/vue-fluent'
import DialogShell from '@/components/DialogShell.vue'
import PlaceTreePicker from './PlaceTreePicker.vue'
import CommunityPicker from './CommunityPicker.vue'
import ZmanimOpinionsPanel from './ZmanimOpinionsPanel.vue'
import RoundingMark from './RoundingMark.vue'

defineProps<{ placeId: number | undefined }>()
const emit = defineEmits<{ close: [], pick: [id: number] }>()
</script>

<template>
  <DialogShell
    width="560px"
    :aria-label="$t('hebrewCalendar.zmanimSettings')"
    :card-style="{ maxHeight: 'calc(100vh - 48px)' }"
    @close="emit('close')"
  >
    <template #title>
      <div class="zs-head">
        <p class="dlg-title">{{ $t('hebrewCalendar.zmanimSettings') }}</p>
        <button class="zs-close" type="button" :title="$t('settings.cancel')" @click="emit('close')">
          <IconDismiss20Regular />
        </button>
      </div>
    </template>
    <div class="zs-body">
      <label class="zs-label">{{ $t('settings.calendar.city') }}</label>
      <PlaceTreePicker :place-id="placeId" @pick="(id) => emit('pick', id)" />
      <label class="zs-label">{{ $t('settings.calendar.community') }}</label>
      <CommunityPicker />
      <p class="zs-legend" data-rounding-legend>
        <span><RoundingMark sign="earlier">18:05</RoundingMark> {{ $t('hebrewCalendar.rounded.legendEarlier') }}</span>
        <span><RoundingMark sign="later">18:05</RoundingMark> {{ $t('hebrewCalendar.rounded.legendLater') }}</span>
      </p>
      <label class="zs-label">{{ $t('hebrewCalendar.chooseOpinions') }}</label>
      <ZmanimOpinionsPanel />
    </div>
  </DialogShell>
</template>

<style scoped>
.zs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.zs-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  background: none;
  border: none;
  border-radius: 6px;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 0;
  /* Icon lines up with the content edge, not the button's padding box. */
  margin-inline-end: -6px;
  flex-shrink: 0;
}
.zs-close svg {
  width: 16px;
  height: 16px;
}
.zs-close:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
  color: var(--text-primary);
}
.zs-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.zs-label {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-secondary);
  margin-top: 6px;
}
.zs-legend {
  margin: 4px 0 0;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
  font-size: 0.8em;
  color: var(--text-secondary);
}
</style>
