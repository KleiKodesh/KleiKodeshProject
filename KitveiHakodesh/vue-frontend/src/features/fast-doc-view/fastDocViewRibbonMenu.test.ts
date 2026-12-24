// @vitest-environment jsdom
// Esc in a ribbon menu: an IME's own is the IME's, a list open in the menu closes first, a field in it has the key first.
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { i18n } from '@/i18n'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useRibbonMenu } from './ribbon/fastDocViewRibbon'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
let app: App | null = null
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = '' })

async function opened(items: ContextMenuItem[]) {
  let menu!: ReturnType<typeof useRibbonMenu>
  app = createApp({
    setup() { menu = useRibbonMenu(); return () => h(ContextMenu, { ref: menu.menuRef, items: menu.menuItems.value }) },
  }).use(i18n)
  app.mount(document.body.appendChild(document.createElement('div')))
  menu.openMenu(document.body.appendChild(document.createElement('button')), items)
  await nextTick()
  await nextTick()
  expect(menu.menuRef.value!.isOpen()).toBe(true)
  return () => menu.menuRef.value!.isOpen()
}
const escape = async (target: EventTarget, isComposing = false) => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing }))
  await nextTick()
}

it('an IME\'s Esc leaves the menu; the next closes it', async () => {
  const isOpen = await opened([{ label: 'a', action: () => {} }])
  await escape(document.body, true)
  expect(isOpen()).toBe(true)
  await escape(document.body)
  expect(isOpen()).toBe(false)
})
it('a list open in a field of the menu: closed first, then the menu', async () => {
  let isListOpen = true
  const field = { render: () => h('input', { onKeydown: (event: KeyboardEvent) => { if (isListOpen) { isListOpen = false; event.preventDefault() } } }) }
  const isOpen = await opened([{ type: 'component', component: field }])
  const input = document.querySelector('.context-menu input')!
  await escape(input)
  expect([isListOpen, isOpen()]).toEqual([false, true])
  await escape(input)
  expect(isOpen()).toBe(false)
})
