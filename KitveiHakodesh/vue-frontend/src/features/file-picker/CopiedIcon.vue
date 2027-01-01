<script lang="ts">
import { h, render, type Component } from 'vue'

/** Each icon as an element, made once: setting its SVG text again for every row is parsed again every time (0.5 ms each, measured). */
const originals = new Map<Component, Element>()
function copyOf(icon: Component, doc: Document): Node {
  let original = originals.get(icon)
  if (!original) {
    const holder = document.createElement('div')
    render(h(icon), holder)
    originals.set(icon, (original = holder.firstElementChild!.cloneNode(true) as Element))
    render(null, holder)
  }
  return doc.importNode(original, true)
}
</script>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'

/** An icon for the rows of a long list: a copy of one element. In the colour of the text around it. */
const props = defineProps<{ icon: Component }>()
const holder = ref<HTMLElement | null>(null)
const draw = () => holder.value?.replaceChildren(copyOf(props.icon, holder.value.ownerDocument))
onMounted(draw)
watch(() => props.icon, draw)
</script>

<template><span ref="holder" class="copied-icon" /></template>

<style scoped>
.copied-icon {
  display: inline-flex;
}
/* The app gives every svg its own grey: here the type's colour holds (a PDF is red). */
.copied-icon :deep(svg) {
  color: inherit;
}
</style>
