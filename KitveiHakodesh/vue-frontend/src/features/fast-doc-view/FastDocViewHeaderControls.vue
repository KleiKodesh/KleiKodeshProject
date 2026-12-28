<script setup lang="ts">
/**
 * The line between a page's text and its header (footer), with what it is called on it, on every page in view: LibreOffice's header and footer controls
 * (paintfrm.cxx SwPageFrame::PaintDecorators -> FrameControlsManager.cxx SetHeaderFooterControl: a dashed line over the page's width at the body's edge;
 * HeaderFooterWin.cxx SwHeaderFooterWin: the name at the line's end). A page without one: a "+" that puts it on (ClickHdl). A page with one: a menu to take it
 * out or put a page number or the number of pages at the caret (ExecuteCommand; its two dialogs, the page style's and the border's, are not here).
 * Laid over the pages, as the field a header is typed in, for the pages are drawn anew under it.
 */
import { nextTick, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconAdd12Regular, IconChevronDown12Regular } from '@iconify-prerendered/vue-fluent'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { marginEdge, pageHeaderLabel, storyOfPage } from './fastDocViewStories'
import { useWhenPlacesMove } from './useWhenPlacesMove'

const props = defineProps<{
  view: HTMLElement
  isHeaderShown: boolean
  isFooterShown: boolean
  /** A header or footer is typed in: the fields go to its caret. */
  isTyping: boolean
  locked: boolean
}>()
const emit = defineEmits<{
  put: [kind: 'header' | 'footer', page: HTMLElement]
  remove: [kind: 'header' | 'footer', page: HTMLElement]
  field: [field: 'PAGE' | 'NUMPAGES']
}>()

interface Control { key: string; kind: 'header' | 'footer'; page: HTMLElement; label: string; isEmpty: boolean; left: number; top: number; width: number; end: number }
const hostWindow = useHostWindow()
const { t } = useI18n()
const viewBox = shallowRef({ left: 0, top: 0, width: 0, height: 0 })
const controls = shallowRef<Control[]>([])
let drawnAs = ''

const places = useWhenPlacesMove(follow)
function follow(): boolean {
  const { view } = props
  places.watchThese([view, ...view.children], view)
  const box = view.getBoundingClientRect(), isRightToLeft = hostWindow.getComputedStyle(hostWindow.document.body).direction === 'rtl'
  const now: Control[] = []
  for (const page of view.querySelectorAll<HTMLElement>('.paged-page[data-header-kind]')) {
    const rect = page.getBoundingClientRect()
    if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right || rect.width === 0) continue
    for (const kind of ['header', 'footer'] as const) {
      const edge = (kind === 'header' ? props.isHeaderShown : props.isFooterShown) ? marginEdge(page, kind) : null
      if (edge === null) continue
      // the name at the end of the text's line, or of what is seen of it (PaintDecorators, nXOff)
      const body = page.querySelector(':scope > .paged-page-body')!.getBoundingClientRect()
      const end = isRightToLeft ? Math.max(body.left, box.left) - rect.left : rect.right - Math.min(body.right, box.right)
      now.push({ key: `${kind} ${page.dataset.pageKey ?? now.length}`, kind, page, label: t(`fastDocView.headerFooterGroup.${pageHeaderLabel(page, kind)}`), isEmpty: !storyOfPage(page, kind),
        left: rect.left - box.left, top: edge - box.top, width: rect.width, end })
    }
  }
  const as = JSON.stringify([box, now.map(({ page: _page, ...one }) => one)])
  if (as === drawnAs && now.every(({ page }, at) => page === controls.value[at]?.page)) return false
  drawnAs = as
  viewBox.value = { left: box.left, top: box.top, width: box.width, height: box.height }
  controls.value = now
  return true
}
watch(() => [props.isHeaderShown, props.isFooterShown], () => places.look(), { immediate: true })

/** Asks before it takes one out (wrtsh1.cxx SwWrtShell::ChangeHeaderOrFooter, DeleteHeaderDialog). */
const removing = shallowRef<Control | null>(null)
function remove() {
  const one = removing.value
  removing.value = null
  if (one) emit('remove', one.kind, one.page)
}
const menuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
const menuItems = shallowRef<ContextMenuItem[]>([])
function press(event: MouseEvent, one: Control) {
  if (one.isEmpty) { emit('put', one.kind, one.page); return }
  const button = event.currentTarget as HTMLElement
  menuItems.value = [
    { type: 'text', label: t(`fastDocView.headerFooterGroup.${one.kind}Remove`), action: () => { removing.value = one } },
    { type: 'separator' },
    { type: 'text', label: t('fastDocView.headerFooterGroup.pageNumber'), disabled: !props.isTyping, action: () => emit('field', 'PAGE') },
    { type: 'text', label: t('fastDocView.headerFooterGroup.pageCount'), disabled: !props.isTyping, action: () => emit('field', 'NUMPAGES') },
  ]
  const { left, right, bottom } = button.getBoundingClientRect()
  void nextTick(() => menuRef.value?.showAtPosition(left, bottom, right))
}
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div class="header-controls" :inert="locked" :style="{ left: `${viewBox.left}px`, top: `${viewBox.top}px`, width: `${viewBox.width}px`, height: `${viewBox.height}px` }">
      <div
        v-for="one in controls" :key="one.key" class="header-control" :class="`header-control--${one.kind}`" :data-test="`${one.kind}-control`"
        :style="{ left: `${one.left}px`, top: `${one.top}px`, width: `${one.width}px`, '--header-control-end': `${one.end}px` }"
      >
        <button
          type="button" class="header-control-name" tabindex="-1" :title="one.label" :aria-haspopup="one.isEmpty ? undefined : 'menu'" :data-test="one.isEmpty ? `${one.kind}-control-add` : `${one.kind}-control-menu`"
          @mousedown.prevent @click="press($event, one)"
        >{{ one.label }}<IconAdd12Regular v-if="one.isEmpty" /><IconChevronDown12Regular v-else /></button>
      </div>
    </div>
    <ContextMenu ref="menuRef" :items="menuItems" />
    <ConfirmDialog
      v-if="removing" :title="$t(`fastDocView.headerFooterGroup.${removing.kind}RemoveTitle`)" :desc="$t(`fastDocView.headerFooterGroup.${removing.kind}RemoveText`)"
      :confirm-label="$t('fastDocView.headerFooterGroup.remove')" take-focus @confirm="remove" @cancel="removing = null"
    />
  </Teleport>
</template>

<style scoped>
/* over the pages alone: a control scrolled out is cut at their edge */
.header-controls {
  position: fixed;
  overflow: clip;
  pointer-events: none;
  z-index: 2;
}
/* HeaderFooterWin.cxx FadeHandler: a quarter each 50 ms */
@keyframes header-control-in { from { opacity: 0; } }
.header-control {
  position: absolute;
  height: 0;
  border-top: 1px dashed var(--accent-color);
  animation: header-control-in 200ms linear;
}
.header-control-name {
  position: absolute;
  inset-inline-end: var(--header-control-end);
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px 2px;
  border: 0;
  background: var(--accent-color);
  color: var(--text-on-accent, #fff);
  font: 11px/1.4 sans-serif;
  white-space: nowrap;
  pointer-events: auto;
  cursor: pointer;
}
.header-control-name > svg { flex: none; color: inherit; }
/* on the text's side of the line for a header, for a footer too (SetOffset, nYFooterOff) */
.header-control--header .header-control-name { top: 0; border-radius: 0 0 4px 4px; }
.header-control--footer .header-control-name { bottom: 1px; border-radius: 4px 4px 0 0; }
</style>
