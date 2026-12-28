<!--
  The icon of an "add" item that closes a collection (UserSpace's "Add folder"): a quiet filled chip with a
  plus, in the icons' 1em box and as large as the folder drawn in it, so the item reads as one of them. As Chrome's new tab page
  draws "Add shortcut": an ordinary tile, only its icon is a neutral chip (most_visited.css
  .tile-icon-container, #addShortcutIcon) - no dashed frame.
-->
<script setup lang="ts">
import { IconAdd20Regular } from '@iconify-prerendered/vue-fluent'
</script>

<template>
  <span class="add-glyph"><IconAdd20Regular class="plus" /></span>
</template>

<style scoped>
.add-glyph {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 1em;
  height: 1em;
}
.add-glyph::before {
  content: '';
  position: absolute;
  inset: 0.09em;
  border-radius: 0.16em;
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.plus {
  position: relative;
  width: 0.62em;
  height: 0.62em;
  color: var(--text-secondary);
}
</style>
