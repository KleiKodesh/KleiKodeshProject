<script lang="ts">
import type { Ref } from 'vue'
/** What a thumbnail asks the Pages view for (PagedViewHost's exposed calls). */
export interface PagedThumbnailSource {
  /** Draws page `page` (1-based) `width` px wide into `container` (the paginator's own drawing, scaled); false when not laid out. */
  draw(page: number, container: HTMLElement, width: number): Promise<boolean>
  /** Width / height of the page. */
  aspect(page: number): number
  /** The page's printed number (section restarts and formats); null when not laid out. */
  label(page: number): string | null
  /** Drawn thumbnails kept for reuse: a bounded cache shared by the panel's rows (see THUMBNAIL_CACHE_SIZE). */
  cache: Map<number, HTMLElement>
  /** Pages drawn anew after an edit [from, to] (1-based): their thumbnails are drawn again. */
  changes?: Ref<{ from: number; to: number; version: number }>
  /** Attributes set on the drawing only (a document stylesheet's scope), never on the panel's own controls. */
  drawingAttributes?: Record<string, string>
}

/** Drawn thumbnails kept (least recently used out): enough for a few screens of the panel scrolled back and forth. */
export const THUMBNAIL_CACHE_SIZE = 40

/**
 * Draws waiting for their turn: one page drawn per animation frame of the window the panel is in (a page draw lays out its
 * text, tab stops and equations), so opening the panel never draws a screenful of pages in one go. No timers.
 */
interface DrawJob { isLive: () => boolean; run: () => Promise<void> }
/** One queue per window: a window that stops painting (closed, minimised) never holds up the others. */
const drawQueues = new WeakMap<Window, { jobs: DrawJob[]; isDrawing: boolean }>()
function enqueueDraw(view: Window, job: DrawJob) {
  let queue = drawQueues.get(view)
  if (!queue) drawQueues.set(view, (queue = { jobs: [], isDrawing: false }))
  queue.jobs.push(job)
  if (queue.isDrawing) return
  queue.isDrawing = true
  const own = queue
  const next = () => {
    // jobs whose row went away are dropped at once; one live draw per frame
    let live: DrawJob | undefined
    while ((live = own.jobs.shift()) && !live.isLive()) { /* dropped */ }
    if (!live) { own.isDrawing = false; return }
    void live.run().finally(() => view.requestAnimationFrame(next))
  }
  view.requestAnimationFrame(next)
}
</script>

<script setup lang="ts">
/**
 * One page's thumbnail (the PDF reader's PdfThumbImage twin): drawn while the row is mounted - in a WindowedScroller only
 * the rows near the view are, so only they draw - shown from the bounded cache when it was drawn before, a placeholder with
 * the loading look until its text is in. Errors go to the console with their details.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

const hostWindow = useHostWindow()

const props = defineProps<{
  page: number
  cssWidth: number
  source: PagedThumbnailSource
  /** Pages laid out so far: a page that could not be drawn yet is tried again when it grows. */
  laidOutCount: number
}>()

const host = ref<HTMLElement | null>(null)
const pending = ref(true)
let generation = 0
/** Where this row's draw is: a queued or running draw is never queued again; only a draw that found the page not laid out is retried. */
let drawState: 'idle' | 'queued' | 'drawing' | 'notLaidOut' | 'done' = 'idle'

function remember(page: number, frame: HTMLElement) {
  const cache = props.source.cache
  cache.delete(page)
  cache.set(page, frame)
  while (cache.size > THUMBNAIL_CACHE_SIZE) cache.delete(cache.keys().next().value as number)
}

function draw() {
  const target = host.value
  if (!target) return
  const mine = ++generation
  const cached = props.source.cache.get(props.page)
  if (cached) {
    remember(props.page, cached)
    target.replaceChildren(cached)
    pending.value = false
    drawState = 'done'
    return
  }
  pending.value = true
  drawState = 'queued'
  const view = target.ownerDocument.defaultView ?? (hostWindow as unknown as Window)          // the window the panel is drawn in
  enqueueDraw(view, { isLive: () => mine === generation && target.isConnected, run: () => drawNow(target, mine) })
}

async function drawNow(target: HTMLElement, mine: number) {
  drawState = 'drawing'
  try {
    const drawn = await props.source.draw(props.page, target, props.cssWidth)
    if (mine !== generation) return
    const frame = target.firstElementChild as HTMLElement | null
    if (drawn && frame) remember(props.page, frame)
    pending.value = !drawn
    drawState = drawn ? 'done' : 'notLaidOut'
  } catch (error) {
    if (mine === generation) drawState = 'notLaidOut'
    console.error('PagedThumbImage: page thumbnail could not be drawn', { page: props.page, error })
  }
}

onMounted(draw)
watch(() => [props.page, props.cssWidth, props.source] as const, draw)
// an edit changed this page: drawn again (its old drawing left the cache with the edit)
watch(() => props.source.changes?.value, (change) => { if (change && props.page >= change.from && props.page <= change.to) draw() })
// a page not drawn yet (the layout had not reached it): tried again as the layout goes on
watch(() => props.laidOutCount, () => { if (drawState === 'notLaidOut') draw() })
onBeforeUnmount(() => { generation++ })
</script>

<template>
  <span class="thumb-pic">
    <span ref="host" class="thumb-drawing" v-bind="source.drawingAttributes ?? {}" />
    <span v-if="pending" class="thumb-pending" />
  </span>
</template>

<style scoped>
.thumb-pic {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
}
.thumb-drawing {
  display: block;
  width: 100%;
  height: 100%;
}
.thumb-pending {
  position: absolute;
  inset: 0;
  background: var(--bg-secondary);
  animation: thumb-pending 1.4s ease-in-out infinite;
}
@keyframes thumb-pending { 0%, 100% { opacity: .35; } 50% { opacity: .7; } }
</style>
