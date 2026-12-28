<script setup lang="ts">
/**
 * The card under a hovered tab: title (two lines), the place in the book, and a picture of a tab that is not
 * in front. Look and motion of Chromium's tab_hover_card_bubble_view.cc (256 wide, picture 256 x 144, 12px text
 * margins, 4px between the lines; 200 ms slide with old text and picture fading out over the new); when it shows
 * is useTabHoverCard.ts. One difference: Chromium's card is a window of its own and stays inside the screen,
 * ours is drawn by the page and stays inside the app window.
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { PREVIEW_HEIGHT, PREVIEW_WIDTH, type TabPreview } from './tabPreviews'

const props = defineProps<{
  tabId: string
  title: string
  place?: string
  /** None for the tab in front, or one not seen since the app started. */
  preview?: TabPreview
  anchor: { left: number; right: number; bottom: number }
  rtl: boolean
  leaving: boolean
  fadeIn: boolean
}>()

const hostWindow = useHostWindow()
const EDGE = 4

const left = computed(() => {
  const wanted = props.rtl ? props.anchor.right - PREVIEW_WIDTH : props.anchor.left
  return Math.max(EDGE, Math.min(wanted, hostWindow.innerWidth - PREVIEW_WIDTH - EDGE))
})

// The height slides with the place (BubbleSlideAnimator moves the whole bounds): it needs a number.
const bodyEl = ref<HTMLElement | null>(null)
const height = ref<number | null>(null)
function measure() {
  if (bodyEl.value) height.value = bodyEl.value.offsetHeight
}
onMounted(measure)
watch(() => [props.tabId, props.title, props.place, props.preview], () => void nextTick(measure))

/** GetPreviewImageSize: stretched to the card when the shape is near it, else cut to it from the top. */
const pictureFit = computed(() => {
  const ratio = (props.preview?.ratio ?? 1) / (PREVIEW_WIDTH / PREVIEW_HEIGHT)
  return ratio >= 0.667 && ratio <= 1.5 ? 'fill' : 'cover'
})
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <!-- Hidden from screen readers: the tab itself carries the same text. -->
    <div
      class="tab-hover-card"
      :class="{ leaving, 'fade-in': fadeIn }"
      :style="{ left: `${left}px`, top: `${anchor.bottom}px`, width: `${PREVIEW_WIDTH}px`, height: height === null ? undefined : `${height}px` }"
      :dir="rtl ? 'rtl' : 'ltr'"
      aria-hidden="true"
    >
      <div ref="bodyEl" class="tab-hover-card-body">
        <div class="tab-hover-card-layers">
          <Transition name="tab-hover-card-swap">
            <div :key="tabId" class="tab-hover-card-text">
              <div class="tab-hover-card-title" dir="auto">{{ title }}</div>
              <div v-if="place" class="tab-hover-card-place" dir="auto">{{ place }}</div>
            </div>
          </Transition>
        </div>
        <div v-if="preview" class="tab-hover-card-layers" :style="{ height: `${PREVIEW_HEIGHT}px` }">
          <Transition name="tab-hover-card-swap">
            <img :key="tabId" class="tab-hover-card-picture" :src="preview.image" :style="{ objectFit: pictureFit }" alt="">
          </Transition>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tab-hover-card {
  position: fixed;
  z-index: 10000;
  overflow: hidden;
  /* Never in the pointer's way (set_hit_test_transparent). */
  pointer-events: none;
  user-select: none;
  border-radius: 8px;
  background: var(--bg-primary);
  color: var(--text-primary);
  box-shadow: 0 0 0 1px var(--border-color), 0 4px 14px rgba(0, 0, 0, 0.25);
  transition: left 0.2s cubic-bezier(0.4, 0, 0.2, 1), height 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}
.tab-hover-card.fade-in {
  animation: tab-hover-card-in 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}
/* No transition back: a card taken over while it fades is whole again at once (CancelFadeOut). */
.tab-hover-card.leaving {
  opacity: 0;
  transform: translateY(-6px);
  transition: opacity 0.15s cubic-bezier(0.4, 0, 0.2, 1), transform 0.15s cubic-bezier(0.4, 0, 0.2, 1);
}
@keyframes tab-hover-card-in {
  from { opacity: 0; transform: translateY(-6px); }
}
.tab-hover-card-layers {
  position: relative;
}
.tab-hover-card-text {
  padding: 12px;
  background: var(--bg-primary);
}
.tab-hover-card-title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
}
.tab-hover-card-place {
  margin-top: 4px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.tab-hover-card-picture {
  display: block;
  width: 100%;
  height: 100%;
  object-position: top;
}
/* The old text / picture lies over the new one and fades out. */
.tab-hover-card-swap-leave-active {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  transition: opacity 0.2s linear;
}
.tab-hover-card-swap-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .tab-hover-card,
  .tab-hover-card.fade-in,
  .tab-hover-card.leaving,
  .tab-hover-card-swap-leave-active {
    animation: none;
    transition: none;
  }
}
</style>
