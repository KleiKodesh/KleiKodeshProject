<script setup lang="ts">
/**
 * A list library inside a ContextMenu row (Home > Paragraph's Bullet / Numbering / Multilevel List menus, Word's galleries): a
 * "None" tile, then one tile per list drawing its first labels, the current one ringed. Keeps the focus in the text
 * (mousedown.prevent); emits close after a pick (ContextMenu hides on it).
 */
export interface ListGalleryChoice {
  key: string
  /** The labels drawn on the tile (one per line); null = the "None" tile. */
  sample: readonly string[] | null
  label: string
}
defineProps<{ choices: ListGalleryChoice[]; current: string | null; onPick: (key: string) => void; testId: string }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="list-gallery" dir="rtl" :data-test="testId" @mousedown.prevent>
    <button
      v-for="choice in choices" :key="choice.key" class="list-tile" :class="{ current: current === choice.key }" :title="choice.label"
      :aria-label="choice.label" :data-test="`${testId}-${choice.key}`" @click="onPick(choice.key); emit('close')"
    >
      <span v-if="choice.sample === null" class="none-label">{{ choice.label }}</span>
      <span v-for="(line, index) in choice.sample ?? []" v-else :key="index" class="tile-line" :style="{ paddingInlineStart: `${index * 6}px` }">
        <span class="tile-label">{{ line }}</span><span class="tile-text" />
      </span>
    </button>
  </div>
</template>

<style scoped>
.list-gallery { display: grid; grid-template-columns: repeat(3, 64px); gap: 4px; padding: 4px; }
.list-tile {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  height: 64px;
  padding: 4px;
  border: 1px solid var(--border-color);
  border-radius: 3px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 10px;
}
.list-tile:hover { border-color: var(--accent-color); }
.list-tile.current { box-shadow: inset 0 0 0 2px var(--accent-color); }
.none-label { align-self: center; font-size: 12px; }
.tile-line { display: flex; align-items: center; gap: 3px; }
.tile-label { white-space: nowrap; }
.tile-text { flex: 1; height: 1px; background: color-mix(in srgb, var(--text-primary) 45%, transparent); }
</style>
